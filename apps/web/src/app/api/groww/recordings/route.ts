import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { getGrowwArchive } from "@/lib/storage";
import { digest } from "@/lib/growwArchive";

const headers = {"Cache-Control":"private, no-store"};
const fail = (status:number) => Response.json({error:"Recording unavailable."},{status,headers});

export async function GET(request:Request) {
  const s = await auth();
  if (!s?.user?.id || !isAdminEmail(s.user.email)) return fail(403);
  const params=new URL(request.url).searchParams;
  const userId=s.user.id, id=params.get("id");
  const where={userId,savedAt:{not:null}};
  if (id) {
    const part = await db.growwRecording.findFirst({where:{...where,id},select:{id:true,digest:true}});
    if (!part?.digest) return fail(404);
    try {
      const csv=await getGrowwArchive(userId,part.id);
      if (digest(csv)!==part.digest) return fail(502);
      return new Response(csv,{headers:{...headers,"Content-Type":"text/csv; charset=utf-8",
        "Content-Disposition":'attachment; filename="groww-'+part.id+'.csv"'}});
    } catch { return fail(502); }
  }
  const kind=params.get("kind"), date=params.get("date");
  if ((kind!=="iv" && kind!=="depth") || !date || !/^\d{4}-\d\d-\d\d$/.test(date)) return fail(400);
  const start=new Date(date+"T00:00:00+05:30");
  if (!Number.isFinite(start.getTime())) return fail(400);
  const parts=await db.growwRecording.findMany({
    where:{...where,kind,first:{gte:start,lt:new Date(start.getTime()+86400000)}},
    select:{id:true,symbol:true,kind:true,first:true,last:true,samples:true,clock:true},
    orderBy:{first:"desc"},take:5000,
  });
  return Response.json({parts},{headers});
}
