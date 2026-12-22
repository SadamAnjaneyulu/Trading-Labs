import "server-only";
import { send } from "@vercel/queue";

export type Task = {type:"tick"; generation:string; due:number} | {type:"archive"; id:string};
export async function enqueue(task:Task, retry=false) {
  const delaySeconds = task.type === "tick" ? Math.max(0,Math.ceil((task.due-Date.now())/1000)) : 0;
  const key = task.type === "tick" ? task.generation+"-"+task.due : task.id;
  await send("groww-market",task,{
    delaySeconds,retentionSeconds:delaySeconds+86400,
    idempotencyKey:task.type+"-"+key+(retry ? "-retry-"+Math.floor(Date.now()/60000) : ""),
  });
}
