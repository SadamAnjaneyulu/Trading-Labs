import "server-only";
import { randomUUID } from "node:crypto";
import type { GrowwConnection } from "@prisma/client";
import { db } from "./db";
import { isAdminEmail } from "./admin";
import { enqueue, type Task } from "./growwQueue";
import { appendObservation, type Observation, uploadPart } from "./growwArchive";
import { growwDepth, growwIV, GrowwError, listing, login, type Credentials, type Session } from "./growwVendor";
import { indiaDate, nextSession, seal, unseal } from "./growwSession";

// Groww allows 150 logins a day, shared with the history download, so a refused one waits.
const LOGIN_RETRY_MS = 600_000;

export async function dispatch(userId:string, retry=false) {
  const connection = await db.growwConnection.findUnique({where:{userId},select:{generation:true,nextAt:true}});
  if (connection?.nextAt) await enqueue({type:"tick",generation:connection.generation,due:connection.nextAt.getTime()},retry);
  const pending = await db.growwRecording.findMany({
    where:{userId,sealed:true,savedAt:null},select:{id:true},orderBy:{first:"asc"},take:30,
  });
  await Promise.all(pending.map(({id}) => enqueue({type:"archive",id},retry)));
}

export async function stopRecording(userId:string,generation:string,message:string) {
  await db.$transaction(async tx => {
    const updated = await tx.growwConnection.updateMany({where:{userId,generation},data:{
      encrypted:null,session:null,sessionEnds:null,nextAt:null,claim:null,leaseUntil:null,message,
    }});
    if (updated.count) await tx.growwRecording.updateMany({where:{userId,generation,sealed:false},data:{sealed:true}});
  });
}

async function collect(c:GrowwConnection, claim:string) {
  const {userId,generation,depth,underlying} = c;
  const now = new Date();
  if (!c.encrypted) return;
  const open = nextSession(now);
  let dates = c.expiries;
  let expiryDay = c.expiryDay;
  let issue = "";
  let refused = false;
  let session:Session|null = null;
  const samples:Observation[] = [];
  if (open <= now) {
    let credentials:Credentials;
    try {
      credentials=unseal<Credentials>(userId,c.encrypted);
      if (c.session && c.sessionEnds && c.sessionEnds>now) session={token:unseal<string>(userId,c.session),endsAt:c.sessionEnds};
    } catch { return stopRecording(userId,generation,"Server key changed. Reconnect Groww."); }
    if (await db.growwRecording.count({where:{userId,savedAt:null,sealed:true}}) >= 24) {
      issue = "Storage uploads are behind. Sampling paused until pending recordings are saved.";
    } else {
      const reads:Promise<void>[] = [];
      const failed = (err:unknown) => {
        if (err instanceof GrowwError && err.login) refused=true;
        issue = err instanceof GrowwError ? err.message : "Groww sampling failed. Retrying.";
      };
      try { session ??= await login(credentials); } catch (err) { failed(err); }
      if (session) {
        const {token}=session;
        if (depth) reads.push(growwDepth(token,depth).then(d => { samples.push({...d,kind:"depth",symbol:depth}); }));
        if (underlying) reads.push((async () => {
          if (expiryDay !== indiaDate(now) || dates.length < 2) {
            dates = (await listing(null,underlying)).expiries;
            expiryDay=indiaDate(now);
          }
          const {ce,pe} = await growwIV(token,underlying,dates);
          samples.push({...ce,kind:"iv",symbol:underlying+":CE"},{...pe,kind:"iv",symbol:underlying+":PE"});
        })());
        for (const result of await Promise.allSettled(reads)) {
          if (result.status === "rejected") failed(result.reason);
        }
      }
    }
  }
  const failures = issue && !samples.length ? c.failures+1 : 0;
  const cadence = refused ? LOGIN_RETRY_MS : Math.min(300,15*2**Math.min(failures,5))*1000;
  const nextAt = nextSession(new Date(Math.max(now.getTime()+cadence,Date.now()+3000)));
  const closing = indiaDate(nextAt) !== indiaDate(now) || nextAt.getTime()-now.getTime() > 300000;
  await db.$transaction(async tx => {
    const changed = await tx.growwConnection.updateMany({where:{userId,generation,claim},
      data:{leaseUntil:null,claim:null,nextAt,
        session:session && !refused ? seal(userId,session.token) : null,sessionEnds:session && !refused ? session.endsAt : null,expiries:dates,expiryDay,message:issue,failures}});
    if (!changed.count) return;
    let newest = 0;
    for (const sample of samples) {
      if (await appendObservation(tx,userId,generation,sample)) newest=Math.max(newest,Date.parse(sample.at));
    }
    if (newest) await tx.growwConnection.update({where:{userId},data:{lastSample:new Date(newest)}});
    // A silent feed must not strand a partial batch while other feeds keep arriving.
    await tx.growwRecording.updateMany({
      where:{userId,generation,sealed:false,...(closing ? {} : {first:{lte:new Date(Date.now()-120000)}})},
      data:{sealed:true},
    });
  },{timeout:15000});
}

// Redelivery after a committed tick re-sends its successor with the same idempotency key.
// A timed-out worker loses its claim before any replacement can write.
export async function processTask(task:Task) {
  if (task.type === "archive") return uploadPart(task.id);
  const c = await db.growwConnection.findUnique({where:{generation:task.generation},include:{user:{select:{email:true}}}});
  if (!c) return;
  if (c.encrypted && c.nextAt && c.nextAt.getTime() === task.due) {
    if (Date.now() < task.due) throw Error("Early delivery");
    if (!isAdminEmail(c.user.email)) await stopRecording(c.userId,c.generation,"Admin access removed.");
    else {
      const claim = randomUUID();
      const won = await db.growwConnection.updateMany({where:{
        generation:c.generation,nextAt:c.nextAt,OR:[{leaseUntil:null},{leaseUntil:{lt:new Date()}}],
      },data:{claim,leaseUntil:new Date(Date.now()+60000)}});
      if (!won.count) throw Error("Collector busy");
      await collect(c,claim);
    }
  }
  await dispatch(c.userId);
}
