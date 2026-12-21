"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { isAdminEmail } from "@/lib/admin";
import { directUploads } from "@/lib/storage";
import { DhanError, expiries, verifyDhan } from "@/lib/dhanVendor";
import { seal, secureDhan, nextSession, indiaDate } from "@/lib/dhanSession";
import { dispatch, stopRecording } from "@/lib/dhanCollector";
import type { DhanInput, DhanStatus } from "@/lib/dhanTypes";
import type { Result } from "./actions";

const config = z.object({
  clientId:z.string().trim().regex(/^\d{5,20}$/),
  token:z.string().trim().min(16).max(8192).regex(/^[!-~]+$/),
  depth:z.string().regex(/^(NSE_EQ|BSE_EQ|NSE_FNO|BSE_FNO):[1-9]\d{0,11}$/).nullable(),
  underlying:z.string().regex(/^(IDX_I|NSE_EQ|BSE_EQ):[1-9]\d{0,11}$/).nullable(),
}).strict().refine(x => x.depth || x.underlying);

async function status(userId:string):Promise<DhanStatus> {
  const storage=directUploads(), secure=secureDhan();
  const row=await db.dhanConnection.findUnique({where:{userId},omit:{encrypted:true}});
  if (!row) return {storage,secure,connection:null};
  const [backlog,latest,oldest] = await Promise.all([
    db.dhanRecording.aggregate({where:{userId,savedAt:null},_sum:{samples:true}}),
    db.dhanRecording.findFirst({where:{userId,savedAt:{not:null}},orderBy:{savedAt:"desc"},select:{savedAt:true}}),
    db.dhanRecording.findFirst({where:{userId,savedAt:null,sealed:true},orderBy:{first:"asc"},select:{first:true}}),
  ]);
  const pending=backlog._sum.samples ?? 0;
  const now=Date.now();
  const stale=!!row.nextAt && row.nextAt.getTime()<now-90000;
  const lag=!!oldest && oldest.first.getTime()<now-240000;
  const stopped=!row.nextAt || row.expiresAt.getTime()<=now;
  const noSession=row.nextAt && row.nextAt.getTime()===row.expiresAt.getTime();
  const state=lag || stale ? "error" : stopped ? "stopped" : row.message ? "error" :
    !row.lastSample || (row.nextAt && row.nextAt.getTime()>now+30000) ? "scheduled" : "running";
  const message=lag ? "Storage uploads are delayed. Pending data is buffered in Neon. Check bucket access and resume." :
    stale ? "The collector is overdue. Resume recording to restart delivery." :
    row.message || (stopped ? "Token expired. Reconnect with a fresh token." : noSession ?
      "The token expires before the next session. Reconnect closer to market open." :
      state==="scheduled" ? "Waiting for the next scheduled sample." : "The cloud recorder is active. Batches upload about every two minutes.");
  return {storage,secure,connection:{masked:row.masked,depth:row.depth,underlying:row.underlying,state,message,
    expiresAt:row.expiresAt.toISOString(),lastSample:row.lastSample?.toISOString()??null,
    next:noSession ? null : row.nextAt?.toISOString()??null,lastArchive:latest?.savedAt?.toISOString()??null,pending}};
}

async function operate(fn?:(userId:string)=>Promise<void>):Promise<Result<DhanStatus>> {
  try {
    const s=await auth();
    if (!s?.user?.id || !isAdminEmail(s.user.email)) return {ok:false,error:"Sign in as a desk admin."};
    if (fn) await fn(s.user.id);
    return {ok:true,data:await status(s.user.id)};
  } catch (error) {
    return {ok:false,error:error instanceof DhanError ? error.message : "Could not update the recorder. Refresh status and try again."};
  }
}

export async function dhanStatus() { return operate(); }

export async function connectDhan(input:DhanInput) {
  return operate(async userId => {
    const parsed=config.safeParse(input);
    if (!parsed.success) throw new DhanError("Check the Dhan client ID, access token and instrument IDs. Use a tradable security for depth.");
    if (!directUploads() || !secureDhan()) throw new DhanError("Configure the private storage bucket and server secret first.");
    const {clientId,token,depth,underlying}=parsed.data;
    const credentials={clientId,token};
    const {expiresAt}=await verifyDhan(credentials);
    const dates=underlying ? await expiries(credentials,underlying) : [];
    if (underlying && dates.length<2) throw new DhanError("This IV underlying needs two or more active future expiries.");
    const generation=randomUUID();
    const now=new Date();
    const nextAt=new Date(Math.min(expiresAt.getTime(),nextSession(now).getTime()));
    const data={generation,depth,underlying,expiresAt,expiries:dates,expiryDay:indiaDate(now),nextAt,
      claim:null,leaseUntil:null,failures:0,message:"",lastSample:null,
      encrypted:seal(userId,credentials),masked:"••••"+clientId.slice(-4)};
    await db.$transaction(async tx => {
      await tx.dhanConnection.upsert({where:{userId},create:{userId,...data},update:data});
      await tx.dhanRecording.updateMany({where:{userId,sealed:false},data:{sealed:true}});
    });
    try { await dispatch(userId); }
    catch {
      await stopRecording(userId,generation,"Queue unavailable. Reconnect to start recording.");
      throw new DhanError("Could not start the Vercel queue. The connection was stopped. Check the queue deployment and reconnect.");
    }
  });
}

export async function disconnectDhan() {
  return operate(async userId => {
    const c=await db.dhanConnection.findUnique({where:{userId},select:{generation:true}});
    if (!c) return;
    await stopRecording(userId,c.generation,"Disconnected. Credentials removed. Existing recordings are retained.");
    try { await dispatch(userId); }
    catch { throw new DhanError("Disconnected. Final archive delivery needs a retry."); }
  });
}

export async function resumeDhan() {
  return operate(async userId => {
    const c=await db.dhanConnection.findUnique({where:{userId},select:{nextAt:true,expiresAt:true}});
    await dispatch(userId,true);
    if (!c?.nextAt || c.expiresAt<=new Date()) throw new DhanError("Pending uploads retried. Reconnect with a valid token to collect new samples.");
  });
}
