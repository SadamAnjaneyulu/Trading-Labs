import "server-only";
import { randomUUID } from "node:crypto";
import type { DhanConnection } from "@prisma/client";
import { db } from "./db";
import { isAdminEmail } from "./admin";
import { enqueue, type Task } from "./dhanQueue";
import { appendObservation, type Observation, uploadPart } from "./dhanArchive";
import { dhanDepth, dhanIV, DhanError, expiries } from "./dhanVendor";
import { indiaDate, nextSession, openSession } from "./dhanSession";

export async function dispatch(userId:string, retry=false) {
  const connection = await db.dhanConnection.findUnique({where:{userId},select:{generation:true,nextAt:true}});
  if (connection?.nextAt) await enqueue({type:"tick",generation:connection.generation,due:connection.nextAt.getTime()},retry);
  const pending = await db.dhanRecording.findMany({
    where:{userId,sealed:true,savedAt:null},select:{id:true},orderBy:{first:"asc"},take:30,
  });
  await Promise.all(pending.map(({id}) => enqueue({type:"archive",id},retry)));
}

export async function stopRecording(userId:string,generation:string,message:string) {
  await db.$transaction(async tx => {
    const updated = await tx.dhanConnection.updateMany({where:{userId,generation},data:{
      encrypted:null,nextAt:null,claim:null,leaseUntil:null,message,
    }});
    if (updated.count) await tx.dhanRecording.updateMany({where:{userId,generation,sealed:false},data:{sealed:true}});
  });
}

async function collect(c:DhanConnection, claim:string) {
  const {userId,generation,depth,underlying} = c;
  const now = new Date();
  if (!c.encrypted || now >= c.expiresAt) return stopRecording(userId,generation,"Token expired. Reconnect Dhan.");
  const open = nextSession(now);
  let dates = c.expiries;
  let expiryDay = c.expiryDay;
  let issue = "";
  const samples:Observation[] = [];
  if (open <= now) {
    let credentials;
    try { credentials=openSession(userId,c.encrypted); }
    catch { return stopRecording(userId,generation,"Server key changed. Reconnect Dhan."); }
    if (await db.dhanRecording.count({where:{userId,savedAt:null,sealed:true}}) >= 24) {
      issue = "Storage uploads are behind. Sampling paused until pending recordings are saved.";
    } else {
      const reads:Promise<void>[] = [];
      if (depth) reads.push(dhanDepth(credentials,depth).then(d => { samples.push({...d,kind:"depth",symbol:depth}); }));
      if (underlying) reads.push((async () => {
        if (expiryDay !== indiaDate(now) || dates.length < 2) {
          dates = await expiries(credentials,underlying);
          expiryDay=indiaDate(now);
        }
        const {ce,pe} = await dhanIV(credentials,underlying,dates);
        samples.push({...ce,kind:"iv",symbol:underlying+":CE"},{...pe,kind:"iv",symbol:underlying+":PE"});
      })());
      for (const result of await Promise.allSettled(reads)) {
        if (result.status !== "rejected") continue;
        const err = result.reason;
        if (err instanceof DhanError && err.expired) return stopRecording(userId,generation,err.message);
        issue = err instanceof DhanError ? err.message : "Dhan sampling failed. Retrying.";
      }
    }
  }
  const failures = issue && !samples.length ? c.failures+1 : 0;
  const cadence = Math.min(300,15*2**Math.min(failures,5))*1000;
  const next = nextSession(new Date(Math.max(now.getTime()+cadence,Date.now()+3000)));
  const nextAt = next < c.expiresAt ? next : c.expiresAt;
  const closing = nextAt >= c.expiresAt || indiaDate(nextAt) !== indiaDate(now) || nextAt.getTime()-now.getTime() > 300000;
  await db.$transaction(async tx => {
    const changed = await tx.dhanConnection.updateMany({where:{userId,generation,claim,expiresAt:{gt:new Date()}},
      data:{leaseUntil:null,claim:null,nextAt,expiries:dates,expiryDay,message:issue,failures}});
    if (!changed.count) return;
    let newest = 0;
    for (const sample of samples) {
      if (await appendObservation(tx,userId,generation,sample)) newest=Math.max(newest,Date.parse(sample.at));
    }
    if (newest) await tx.dhanConnection.update({where:{userId},data:{lastSample:new Date(newest)}});
    // A silent feed must not strand a partial batch while other feeds keep arriving.
    await tx.dhanRecording.updateMany({
      where:{userId,generation,sealed:false,...(closing ? {} : {first:{lte:new Date(Date.now()-120000)}})},
      data:{sealed:true},
    });
  },{timeout:15000});
}

// Redelivery after a committed tick re-sends its successor with the same idempotency key.
// A timed-out worker loses its claim before any replacement can write.
export async function processTask(task:Task) {
  if (task.type === "archive") return uploadPart(task.id);
  const c = await db.dhanConnection.findUnique({where:{generation:task.generation},include:{user:{select:{email:true}}}});
  if (!c) return;
  if (c.encrypted && c.nextAt && c.nextAt.getTime() === task.due) {
    if (Date.now() < task.due) throw Error("Early delivery");
    if (!isAdminEmail(c.user.email)) await stopRecording(c.userId,c.generation,"Admin access removed.");
    else {
      const claim = randomUUID();
      const won = await db.dhanConnection.updateMany({where:{
        generation:c.generation,nextAt:c.nextAt,OR:[{leaseUntil:null},{leaseUntil:{lt:new Date()}}],
      },data:{claim,leaseUntil:new Date(Date.now()+60000)}});
      if (!won.count) throw Error("Collector busy");
      await collect(c,claim);
      if (Date.now()>=c.expiresAt.getTime()) await stopRecording(c.userId,c.generation,"Token expired. Reconnect Dhan.");
    }
  }
  await dispatch(c.userId);
}
