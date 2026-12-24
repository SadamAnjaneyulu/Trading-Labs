import { redirect } from "next/navigation";

/** The next session now sits under the chart on the Day view. Old links land there. */
export default async function NextDay({ searchParams }: { searchParams: Promise<{ at?: string }> }) {
  const { at } = await searchParams;
  redirect(at ? `/app/markets?${new URLSearchParams({ at })}` : "/app/markets");
}
