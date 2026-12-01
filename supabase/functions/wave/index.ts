// Vessel Doors — Wave invoicing bridge.
// Secrets (Supabase > Edge Functions > Secrets): WAVE_TOKEN (required), WAVE_BUSINESS_ID (optional).
// Every call must come from a signed-in team member; door reads/writes go through RLS with the caller's JWT.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const WAVE_URL = "https://gql.waveapps.com/graphql/public";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

class UserError extends Error {}

async function wave(query: string, variables: Record<string, unknown> = {}) {
  const token = Deno.env.get("WAVE_TOKEN");
  if (!token) throw new UserError("Wave is not connected yet (missing WAVE_TOKEN secret).");
  const r = await fetch(WAVE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors?.length) {
    const msg = j.errors?.map((e: { message: string }) => e.message).join("; ") || `Wave HTTP ${r.status}`;
    throw new UserError("Wave: " + msg);
  }
  return j.data;
}

function mutationOk(res: { didSucceed: boolean; inputErrors?: { message: string; path?: string[] }[] }, what: string) {
  if (!res?.didSucceed) {
    const m = (res?.inputErrors || []).map((e) => `${(e.path || []).join(".")}: ${e.message}`).join("; ");
    throw new UserError(`Wave could not ${what}${m ? " — " + m : ""}`);
  }
}

let cachedBiz: { id: string; name: string } | null = null;
async function business() {
  if (cachedBiz) return cachedBiz;
  const want = Deno.env.get("WAVE_BUSINESS_ID");
  const d = await wave(`query { businesses(page: 1, pageSize: 50) { edges { node { id name isPersonal isArchived } } } }`);
  const all = (d.businesses?.edges || []).map((e: { node: any }) => e.node);
  const pick = want ? all.find((b: any) => b.id === want) : all.find((b: any) => !b.isPersonal && !b.isArchived) || all[0];
  if (!pick) throw new UserError("No Wave business found on this token.");
  cachedBiz = { id: pick.id, name: pick.name };
  return cachedBiz;
}

const money = (m: { value?: string } | null) => (m?.value != null ? Number(String(m.value).replace(/,/g, "")) : null);

const INVOICE_FIELDS = `id invoiceNumber status viewUrl total { value } amountDue { value }`;

async function products() {
  const biz = await business();
  const out: { id: string; name: string; unitPrice: number | null; description: string | null }[] = [];
  for (let page = 1; page <= 10; page++) {
    const d = await wave(
      `query($id: ID!, $page: Int!) { business(id: $id) { products(page: $page, pageSize: 100, sort: [NAME_ASC], isSold: true, isArchived: false) {
        pageInfo { totalPages } edges { node { id name unitPrice description } } } } }`,
      { id: biz.id, page },
    );
    const p = d.business.products;
    out.push(...p.edges.map((e: any) => ({ id: e.node.id, name: e.node.name, unitPrice: e.node.unitPrice != null ? Number(e.node.unitPrice) : null, description: e.node.description })));
    if (page >= (p.pageInfo?.totalPages || 1)) break;
  }
  return { business: biz.name, products: out };
}

async function findCustomer(bizId: string, email: string) {
  try {
    const d = await wave(
      `query($id: ID!, $email: String) { business(id: $id) { customers(page: 1, pageSize: 5, sort: [CREATED_AT_ASC], email: $email) { edges { node { id email } } } } }`,
      { id: bizId, email },
    );
    const hit = d.business.customers.edges.map((e: any) => e.node).find((c: any) => (c.email || "").toLowerCase() === email.toLowerCase());
    return hit?.id || null;
  } catch {
    return null; // filter not supported → create a new customer instead
  }
}

function splitAddress(addr: string | null) {
  // "412 Main St, Grapevine, TX 76051" → line1 / city / postal
  if (!addr) return null;
  const parts = addr.split(",").map((s) => s.trim()).filter(Boolean);
  const zip = addr.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  const city = parts.length > 1 ? parts[1].replace(/\b(TX|Texas)\b.*$/i, "").trim() : undefined;
  return { addressLine1: parts[0], city: city || undefined, provinceCode: "US-TX", countryCode: "US", postalCode: zip };
}

async function createInvoice(sb: any, body: any, callerEmail: string) {
  const { door_id, items, email, memo } = body || {};
  if (!door_id) throw new UserError("Missing door.");
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError("Enter the customer's email — Wave emails the invoice there.");
  if (!Array.isArray(items) || !items.length) throw new UserError("Add at least one product.");

  const { data: door, error } = await sb.from("doors").select("*").eq("id", door_id).maybeSingle();
  if (error) throw new UserError(error.message);
  if (!door) throw new UserError("Door not found or you are not on the team list.");
  if (door.wave_invoice_id) throw new UserError(`This door already has invoice #${door.invoice_number}.`);
  if (!door.homeowner) throw new UserError("Add the homeowner's name first.");

  const biz = await business();
  let customerId = door.wave_customer_id || (await findCustomer(biz.id, email));
  if (!customerId) {
    const addr = splitAddress(door.address);
    const input: Record<string, unknown> = { businessId: biz.id, name: door.homeowner, email, phone: door.phone || undefined };
    if (addr) input.address = addr;
    let d = await wave(`mutation($input: CustomerCreateInput!) { customerCreate(input: $input) { didSucceed inputErrors { message path } customer { id } } }`, { input });
    if (!d.customerCreate.didSucceed && addr) {
      // address parsing is best-effort; retry without it rather than fail the sale
      delete input.address;
      d = await wave(`mutation($input: CustomerCreateInput!) { customerCreate(input: $input) { didSucceed inputErrors { message path } customer { id } } }`, { input });
    }
    mutationOk(d.customerCreate, "create the customer");
    customerId = d.customerCreate.customer.id;
  }

  const lineItems = items.map((it: any) => {
    const li: Record<string, unknown> = { productId: it.productId, quantity: String(Number(it.quantity) || 1) };
    if (it.unitPrice != null && it.unitPrice !== "") li.unitPrice = String(Number(it.unitPrice));
    return li;
  });
  const created = await wave(
    `mutation($input: InvoiceCreateInput!) { invoiceCreate(input: $input) { didSucceed inputErrors { message path } invoice { ${INVOICE_FIELDS} } } }`,
    { input: { businessId: biz.id, customerId, status: "SAVED", items: lineItems, memo: memo || undefined } },
  );
  mutationOk(created.invoiceCreate, "create the invoice");
  let inv = created.invoiceCreate.invoice;

  // Save what we have right away so a failure in approve/send never loses the invoice link.
  const save = async (extra: Record<string, unknown> = {}) => {
    const { error: e } = await sb.from("doors").update({
      wave_customer_id: customerId, wave_invoice_id: inv.id, invoice_number: inv.invoiceNumber, invoice_url: inv.viewUrl,
      invoice_status: inv.status, invoice_total: money(inv.total), invoice_due: money(inv.amountDue),
      invoiced_at: new Date().toISOString(), invoiced_by: callerEmail, email: door.email || email, ...extra,
    }).eq("id", door_id);
    if (e) throw new UserError("Invoice made in Wave but not saved to the door: " + e.message);
  };
  await save();

  if (inv.status === "DRAFT") {
    const a = await wave(`mutation($input: InvoiceApproveInput!) { invoiceApprove(input: $input) { didSucceed inputErrors { message path } invoice { ${INVOICE_FIELDS} } } }`, { input: { invoiceId: inv.id } });
    mutationOk(a.invoiceApprove, "approve the invoice");
    inv = a.invoiceApprove.invoice;
  }
  const s = await wave(
    `mutation($input: InvoiceSendInput!) { invoiceSend(input: $input) { didSucceed inputErrors { message path } invoice { ${INVOICE_FIELDS} } } }`,
    { input: { invoiceId: inv.id, to: [email], attachPDF: true, subject: `Invoice from ${biz.name}`, message: `Thanks for choosing ${biz.name}! Your invoice is attached, and you can pay online with the Pay Now button.` } },
  );
  if (!s.invoiceSend?.didSucceed) {
    await save();
    const m = (s.invoiceSend?.inputErrors || []).map((e: any) => e.message).join("; ");
    throw new UserError(`Invoice #${inv.invoiceNumber} was created in Wave but not emailed${m ? " — " + m : ""}. Send it from Wave.`);
  }
  inv = s.invoiceSend.invoice || inv;
  await save();
  return { invoiceNumber: inv.invoiceNumber, status: inv.status, total: money(inv.total), url: inv.viewUrl };
}

async function refresh(sb: any, body: any) {
  let q = sb.from("doors").select("id, wave_invoice_id, invoice_status").not("wave_invoice_id", "is", null);
  if (Array.isArray(body?.door_ids) && body.door_ids.length) q = q.in("id", body.door_ids.slice(0, 50));
  else q = q.not("invoice_status", "in", "(PAID,OVERPAID)").limit(50);
  const { data: rows, error } = await q;
  if (error) throw new UserError(error.message);
  const biz = await business();
  let changed = 0;
  for (const r of rows || []) {
    const d = await wave(`query($b: ID!, $i: ID!) { business(id: $b) { invoice(id: $i) { ${INVOICE_FIELDS} } } }`, { b: biz.id, i: r.wave_invoice_id });
    const inv = d.business?.invoice;
    if (!inv) continue;
    const upd = { invoice_status: inv.status, invoice_total: money(inv.total), invoice_due: money(inv.amountDue), invoice_url: inv.viewUrl };
    const { error: e } = await sb.from("doors").update(upd).eq("id", r.id);
    if (!e && inv.status !== r.invoice_status) changed++;
  }
  return { checked: rows?.length || 0, updated: changed };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") || "";
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u } = await sb.auth.getUser();
    const email = u?.user?.email;
    if (!email) return json({ error: "Sign in first." }, 401);
    const { data: member } = await sb.from("team_members").select("email").ilike("email", email).maybeSingle();
    if (!member) return json({ error: "You are not on the team list." }, 403);

    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case "products": return json(await products());
      case "invoice": return json(await createInvoice(sb, body, email));
      case "refresh": return json(await refresh(sb, body));
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: "Something went wrong talking to Wave. Try again." }, 500);
  }
});
