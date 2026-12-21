import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Task } from "../dhanQueue";
import { db } from "../db";
import { connectDhan, disconnectDhan, dhanStatus } from "@/app/dhanActions";
import { processTask } from "../dhanCollector";
import { GET } from "@/app/api/dhan/recordings/route";
import { parseRecording } from "../market";

const fixtures=vi.hoisted(()=>({id:"",email:"dhan-fixture@example.test",tasks:[] as Task[]}));
vi.mock("server-only",()=>({}));
vi.mock("@/auth",()=>({auth:async()=>({user:{id:fixtures.id,email:fixtures.email}})}));
vi.mock("@vercel/queue",()=>({send:async (_topic:string,task:Task)=>{fixtures.tasks.push(task);}}));

// Opt in only on a disposable migrated local database. The HTTP server exercises actual S3 signing and gzip.
const local = process.env.DHAN_LOCAL_TEST==="1" && /^postgres(?:ql)?:\/\/[^/]+@127\.0\.0\.1:\d+\//.test(process.env.DATABASE_URL??"");
it.skipIf(!local)("collects three streams once, verifies uploads, isolates playback and fences queued jobs",async()=>{
  const bucket=new Map<string,Buffer>();
  let broken=true;
  const server=createServer(async(req,res)=>{
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ")) {res.writeHead(403).end();return;}
    const key=req.url!;
    if(req.method==="PUT") {
      const data:Buffer[]=[];
      for await (const piece of req) data.push(piece);
      bucket.set(key,Buffer.concat(data));res.end();return;
    }
    if(broken){res.writeHead(403).end();return;}
    res.end(bucket.get(key));
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const endpoint="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const user=await db.user.create({data:{email:randomUUID()+"@example.test"}});
  fixtures.id=user.id;fixtures.email=user.email!;
  const realFetch=fetch;
  const token="fixture-test-dhan-access-token";
  try {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date("2026-01-06T04:00:00Z"));
    for(const [k,v] of Object.entries({ADMIN_EMAILS:fixtures.email,AUTH_SECRET:"fixture",
      LAKE_ROOT:"s3://private-bucket/lake",S3_ENDPOINT:endpoint,S3_REGION:"us-west-004",
      S3_ACCESS_KEY_ID:"fixture",S3_SECRET_ACCESS_KEY:"fixture"})) vi.stubEnv(k,v);
    const strike={ce:{implied_volatility:18},pe:{implied_volatility:22}};
    vi.stubGlobal("fetch",async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=input instanceof Request ? input.url : String(input);
      if(url.startsWith(endpoint+"/")) return realFetch(input,init);
      if (!url.startsWith("https://api.dhan.co/")) throw Error("Unexpected endpoint");
      if (url.endsWith("/profile")) return Response.json({dhanClientId:"12345678",dataPlan:"Active"});
      if (url.endsWith("/expirylist")) return Response.json({data:["2026-01-15","2026-01-22"]});
      if (url.endsWith("/optionchain")) return Response.json({data:{oc:{"100":strike,"105":strike}}});
      if (url.endsWith("/quote")) return Response.json({data:{NSE_EQ:{14366:{depth:{
        buy:[{price:100,quantity:5}],sell:[{price:101,quantity:10}]}}}}});
      throw Error("Unexpected vendor request");
    });
    const connected=await connectDhan({clientId:"12345678",token,depth:"NSE_EQ:14366",underlying:"IDX_I:13"});
    expect(connected.ok).toBe(true);
    expect(JSON.stringify(connected)).not.toContain(token);
    const first=fixtures.tasks[0];
    expect(first.type).toBe("tick");
    await processTask(first);
    await processTask(first);
    const where={userId:user.id};
    expect(await db.marketFrame.count({where})).toBe(3);
    expect((await db.dhanRecording.aggregate({where,_sum:{samples:true}}))._sum.samples).toBe(3);
    for(let i=1;i<8;i++){
      vi.setSystemTime(Date.now()+15000);
      await processTask(fixtures.tasks.filter(t=>t.type==="tick").at(-1)!);
    }
    const parts=fixtures.tasks.filter(t=>t.type==="archive");
    expect(parts).toHaveLength(3);
    await expect(processTask(parts[0])).rejects.toThrow();
    expect((await db.dhanRecording.findUniqueOrThrow({where:{id:parts[0].id}})).csv).toBeTruthy();
    broken=false;
    for(const t of parts) await processTask(t);
    expect(bucket.size).toBe(3);
    expect(await db.dhanRecording.count({where:{...where,csv:null,savedAt:{not:null}}})).toBe(3);
    const route=(q:string)=>GET(new Request("http://localhost/api/dhan/recordings?"+q));
    const list=await (await route("kind=iv&date=2026-01-06")).json();
    expect(list.parts).toHaveLength(2);
    const query="id="+list.parts[0].id;
    expect(parseRecording("iv",await (await route(query)).text())).toHaveLength(8);
    fixtures.id=randomUUID();
    expect((await route(query)).status).toBe(404);
    fixtures.id=user.id;
    vi.setSystemTime(Date.now()+15000);
    await processTask(fixtures.tasks.filter(t=>t.type==="tick").at(-1)!);
    const queued=fixtures.tasks.filter(t=>t.type==="tick").at(-1)!;
    expect((await disconnectDhan()).ok).toBe(true);
    await processTask(queued);
    expect((await db.dhanConnection.findUniqueOrThrow({where})).encrypted).toBeNull();
    expect(await db.dhanRecording.count({where:{...where,sealed:false}})).toBe(0);
    expect(await db.dhanRecording.count({where})).toBe(6);
    vi.stubEnv("ADMIN_EMAILS","");
    expect((await dhanStatus()).ok).toBe(false);
  } finally {
    vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();
    server.close();await db.user.delete({where:{id:user.id}});
  }
},45000);
