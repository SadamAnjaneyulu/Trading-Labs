"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { isAdminEmail } from "@/lib/admin";
import { directUploads } from "@/lib/storage";
import { readConnection } from "@/lib/brokers/store";
import { GrowwError, listing, login } from "@/lib/growwVendor";
import { seal, secureGroww, nextSession, indiaDate } from "@/lib/growwSession";
import { dispatch, stopRecording } from "@/lib/growwCollector";
import type { GrowwInput, GrowwStatus } from "@/lib/growwTypes";
import type { Result } from "./actions";

const config = z.object({
  // Both left empty means "use the Groww keys saved on the Brokers page".
  apiKey:z.union([z.literal(""),z.string().trim().min(16).max(8192).regex(/^[!-~]+$/)]),
  secret:z.union([z.literal(""),z.string().trim().min(8).max(1024).regex(/^[!-~]+$/)]),
  depth:z.string().regex(/^(NSE|BSE):[A-Z0-9][A-Z0-9&_-]{0,49}$/).nullable(),
  underlying:z.string().regex(/^(NSE|BSE):[A-Z0-9][A-Z0-9&_-]{0,29}$/).nullable(),
}).strict().refine(x => x.depth || x.underlying);

async function status(userId:string):Promise<GrowwStatus> {
  const storage=directUploads(), secure=secureGroww();
  const row=await db.growwConnection.findUnique({where:{userId},omit:{encrypted:true,session:true}});
  if (!row) return {storage,secure,connection:null};
  const [backlog,latest,oldest] = await Promise.all([
    db.growwRecording.aggregate({where:{userId,savedAt:null},_sum:{samples:true}}),
    db.growwRecording.findFirst({where:{userId,savedAt:{not:null}},orderBy:{savedAt:"desc"},select:{savedAt:true}}),
    db.growwRecording.findFirst({where:{userId,savedAt:null,sealed:true},orderBy:{first:"asc"},select:{first:true}}),
  ]);
  const pending=backlog._sum.samples ?? 0;
  const now=Date.now();
  const stale=!!row.nextAt && row.nextAt.getTime()<now-90000;
  const lag=!!oldest && oldest.first.getTime()<now-240000;
  const stopped=!row.nextAt;
  const state=lag || stale ? "error" : stopped ? "stopped" : row.message ? "error" :
    !row.lastSample || (row.nextAt && row.nextAt.getTime()>now+30000) ? "scheduled" : "running";
  const message=lag ? "Storage uploads are delayed. Pending data is buffered in Neon. Check bucket access and resume." :
    stale ? "The collector is overdue. Resume recording to restart delivery." :
    row.message || (stopped ? "Reconnect Groww to record." : state==="scheduled" ? "Waiting for the next scheduled sample. Approve the Groww key each trading day before 09:15 IST." : "The cloud recorder is active. Batches upload about every two minutes.");
  return {storage,secure,connection:{masked:row.masked,depth:row.depth,underlying:row.underlying,state,message,
    loginUntil:row.sessionEnds && row.sessionEnds.getTime()>now ? row.sessionEnds.toISOString() : null,lastSample:row.lastSample?.toISOString()??null,
    next:row.nextAt?.toISOString()??null,lastArchive:latest?.savedAt?.toISOString()??null,pending}};
}

async function operate(fn?:(userId:string)=>Promise<void>):Promise<Result<GrowwStatus>> {
  try {
    const s=await auth();
    if (!s?.user?.id || !isAdminEmail(s.user.email)) return {ok:false,error:"Sign in as a desk admin."};
    if (fn) await fn(s.user.id);
    return {ok:true,data:await status(s.user.id)};
  } catch (error) {
    return {ok:false,error:error instanceof GrowwError ? error.message : "Could not update the recorder. Refresh status and try again."};
  }
}

export async function growwStatus() { return operate(); }

export async function connectGroww(input:GrowwInput) {
  return operate(async userId => {
    const parsed=config.safeParse(input);
    if (!parsed.success) throw new GrowwError("Check the Groww API key, the secret and the symbols, such as NSE:RELIANCE.");
    if (!directUploads() || !secureGroww()) throw new GrowwError("Configure the private storage bucket and server secret first.");
    const {depth,underlying}=parsed.data;
    let {apiKey,secret}=parsed.data, totp:boolean|undefined;
    if (!apiKey && !secret) {
      const saved=(await readConnection(userId,"groww"))?.keys;
      if (!saved?.key || !saved.secret) throw new GrowwError("Enter your Groww API key and secret, or save them on the Brokers page first.");
      ({key:apiKey,secret,totp}=saved as {key:string;secret:string;totp?:boolean});
    } else if (!apiKey || !secret) throw new GrowwError("Enter both the Groww API key and the secret.");
    const credentials={apiKey,secret,...(totp?{totp}:{})};
    const {expiries:dates}=await listing(depth,underlying);
    const {token,endsAt}=await login(credentials);
    const generation=randomUUID();
    const now=new Date();
    const nextAt=nextSession(now);
    const data={generation,depth,underlying,session:seal(userId,token),sessionEnds:endsAt,expiries:dates,expiryDay:indiaDate(now),nextAt,
      claim:null,leaseUntil:null,failures:0,message:"",lastSample:null,
      encrypted:seal(userId,credentials),masked:"••••"+apiKey.slice(-4)};
    await db.$transaction(async tx => {
      await tx.growwConnection.upsert({where:{userId},create:{userId,...data},update:data});
      await tx.growwRecording.updateMany({where:{userId,sealed:false},data:{sealed:true}});
    });
    try { await dispatch(userId); }
    catch {
      await stopRecording(userId,generation,"Queue unavailable. Reconnect to start recording.");
      throw new GrowwError("Could not start the Vercel queue. The connection was stopped. Check the queue deployment and reconnect.");
    }
  });
}

export async function disconnectGroww() {
  return operate(async userId => {
    const c=await db.growwConnection.findUnique({where:{userId},select:{generation:true}});
    if (!c) return;
    await stopRecording(userId,c.generation,"Disconnected. Credentials removed. Existing recordings are retained.");
    try { await dispatch(userId); }
    catch { throw new GrowwError("Disconnected. Final archive delivery needs a retry."); }
  });
}

export async function resumeGroww() {
  return operate(async userId => {
    // Sample straight away, so approving the key does not have to wait out the login pause.
    const {count}=await db.growwConnection.updateMany({
      where:{userId,nextAt:{not:null},OR:[{leaseUntil:null},{leaseUntil:{lt:new Date()}}]},
      data:{nextAt:nextSession(new Date()),claim:null,leaseUntil:null,failures:0,message:""},
    });
    await dispatch(userId,true);
    if (!count && !await db.growwConnection.count({where:{userId,nextAt:{not:null}}}))
      throw new GrowwError("Pending uploads retried. Reconnect Groww to collect new samples.");
  });
}
