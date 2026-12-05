import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { parseFilters } from "@/lib/filters";
import { suggest, SUGGEST_FIELDS, type SuggestField } from "@/lib/jobs";

export const dynamic = "force-dynamic";

/** Autocomplete of the Inbox city and company filters: `?field=city&q=mont&country=CA`. */
export async function GET(req: Request) {
  await currentUser();
  const sp = new URL(req.url).searchParams;
  const field = sp.get("field") as SuggestField;
  if (!SUGGEST_FIELDS.includes(field))
    return NextResponse.json({ error: "field" }, { status: 400 });
  const rows = await suggest(field, sp.get("q") ?? "", parseFilters(sp).country);
  return NextResponse.json(rows, { headers: { "cache-control": "private, max-age=60" } });
}
