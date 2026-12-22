import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { getGrowwArchive, putGrowwArchive } from "./storage";
import { maxAge, parseRecording, validateRows, type Kind, type Frame } from "./market";

export type Observation = Frame & {clock:"exchange"|"observed"; symbol:string; kind:Kind};
export const digest = (csv:string) => createHash("sha256").update(csv).digest("hex");

// Called with the connection row locked. Archive and displayed quote commit together.
export async function appendObservation(tx: Prisma.TransactionClient, userId:string, generation:string, sample:Observation) {
  const {kind,symbol,clock,rows} = sample;
  validateRows(kind,rows);
  const at = new Date(sample.at);
  const age = Date.now()-at.getTime();
  if (!Number.isFinite(age) || age < -2000 || age > maxAge(kind)) throw Error("Stale snapshot");
  const changed = await tx.$executeRaw`
    INSERT INTO "MarketFrame" ("userId","kind","provider","symbol","at","clock","rows")
    VALUES (${userId},${kind},'Groww',${symbol},${at},${clock},${JSON.stringify(rows)}::jsonb)
    ON CONFLICT ("userId","kind","provider","symbol") DO UPDATE
      SET "at"=EXCLUDED."at", "rows"=EXCLUDED."rows", "clock"=EXCLUDED."clock"
      WHERE "MarketFrame"."at" < EXCLUDED."at"`;
  if (!changed) return false;
  const csv = rows.map(row => [at.toISOString(),...row].join(",")).join("\n")+"\n";
  const stream = {userId,generation,kind,symbol};
  const part = await tx.growwRecording.findFirst({where:{...stream,sealed:false}});
  if (part?.csv) {
    const combined = part.csv+csv;
    let compatible = part.clock === clock && at.getTime()-part.first.getTime() < 120000 &&
      part.first.toISOString().slice(0,10) === at.toISOString().slice(0,10);
    if (compatible) {
      try { parseRecording(kind,combined); } catch { compatible=false; }
    }
    if (compatible) {
      await tx.growwRecording.update({where:{id:part.id},data:{
        csv:combined,last:at,samples:{increment:1},sealed:part.samples>=7,
      }});
      return true;
    }
    await tx.growwRecording.update({where:{id:part.id},data:{sealed:true}});
  }
  await tx.growwRecording.create({data:{...stream,clock,first:at,last:at,samples:1,csv}});
  return true;
}

export async function uploadPart(id:string) {
  const part = await db.growwRecording.findUnique({where:{id}});
  if (!part?.sealed || !part.csv || part.savedAt) return;
  await putGrowwArchive(part.userId,id,part.csv);
  const hash = digest(part.csv);
  if (digest(await getGrowwArchive(part.userId,id)) !== hash) throw Error("Archive verification failed");
  await db.growwRecording.updateMany({where:{id,savedAt:null},data:{digest:hash,savedAt:new Date(),csv:null}});
}
