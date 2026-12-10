/*
 * ตัวต่อ Supabase จำลองที่ต่อกับฐานข้อมูลทดสอบจริง (รอบที่ 305)
 *
 * ไม่มี PostgREST กับ GoTrue ในฐานทดสอบ ตัวนี้จึงแปลคำสั่งของ supabase-js เป็น SQL
 * แล้วรันด้วยบทบาทเดียวกับของจริง — กุญแจระบบ = service_role · คนที่ล็อกอิน = authenticated
 * สิทธิ์ RLS และทริกเกอร์จึงเป็นของจริงทั้งหมด ที่จำลองมีแค่ชั้นขนส่ง
 *
 * ทุกคำสั่งรันบนธุรกรรมที่ส่งเข้ามา (savepoint ต่อคำสั่ง) ชุดตรวจถอยคืนทั้งก้อนตอนจบ
 *
 * ใช้คู่กับ load-ts.mjs:
 *   const fake = fakeSupabase(tx);
 *   const load = loadTs({ stubs: fake.stubs });
 */
export const SERVICE_KEY = "test-service-key";
export const ANON_KEY = "test-anon-key";

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (s) => {
  const v = String(s).trim();
  if (!IDENT.test(v)) throw new Error(`ชื่อช่องผิดรูป: ${v}`);
  return `"${v}"`;
};

export function fakeSupabase(tx) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;

  /* คนที่กำลังล็อกอินอยู่ (cookie ของคำขอ) — ชุดตรวจเป็นคนตั้ง */
  const session = { userId: null };
  /* ธุรกรรมเดียวใช้ร่วมกัน คำสั่งที่ยิงพร้อมกันต้องเข้าคิว ไม่งั้น savepoint ไขว้กัน */
  let tail = Promise.resolve();
  const queued = (fn) => {
    const run = tail.then(fn);
    tail = run.then(() => {}, () => {});
    return run;
  };

  /** รัน SQL ในบทบาทที่กำหนด — คืนแถว หรือ error แบบเดียวกับ supabase-js */
  const run = (who, text, params = []) =>
    queued(async () => {
      let rows = null;
      let count = 0;
      try {
        await tx.savepoint(async (sp) => {
          if (who.role) {
            await sp.unsafe(`set local role ${who.role}`);
            await sp`select set_config('request.jwt.claims', ${JSON.stringify(
              who.sub ? { sub: who.sub, role: who.role } : { role: who.role },
            )}, true)`;
          }
          const r = await sp.unsafe(text, params);
          rows = [...r];
          count = r.count ?? r.length;
          await sp.unsafe("reset role");
          await sp`select set_config('request.jwt.claims', '', true)`;
        });
        return { rows, count, error: null };
      } catch (e) {
        return { rows: null, count: 0, error: { message: e.message, code: e.code } };
      }
    });

  /* ── from(ตาราง) ── */
  class Query {
    constructor(who, table) {
      Object.assign(this, { who, table, op: "select", cols: "*", wheres: [], params: [], orders: [] });
    }
    param(v) { this.params.push(v); return `$${this.params.length}`; }
    select(cols = "*", opts = {}) {
      if (this.op === "select") this.cols = cols; else this.returning = cols;
      this.wantCount = Boolean(opts.count);
      return this;
    }
    insert(v) { this.op = "insert"; this.values = [v].flat(); return this; }
    upsert(v, o = {}) { this.op = "insert"; this.values = [v].flat(); this.conflict = o.onConflict; return this; }
    update(v) { this.op = "update"; this.values = [v]; return this; }
    delete() { this.op = "delete"; return this; }
    filter(col, op, v) { this.pending = [...(this.pending ?? []), { col, op, v }]; return this; }
    eq(c, v) { return this.filter(c, "=", v); }
    neq(c, v) { return this.filter(c, "<>", v); }
    is(c, v) { return this.filter(c, "is", v); }
    /* PostgREST แปลง * เป็น % ใน like/ilike — จำลองให้ตรง ไม่งั้นช่องโหว่ wildcard จะมองไม่เห็น */
    ilike(c, v) { return this.filter(c, "ilike", String(v).replaceAll("*", "%")); }
    in(c, v) { return this.filter(c, "in", v); }
    /* รองรับเฉพาะรูป a.eq.x,b.eq.y ที่โค้ดใช้อยู่ */
    or(expr) {
      this.ors = [...(this.ors ?? []), String(expr).split(",").map((part) => {
        const [col, op, ...rest] = part.split(".");
        if (op !== "eq") throw new Error(`or() ยังไม่รองรับตัวเทียบ ${op}`);
        return { col, v: rest.join(".") };
      })];
      return this;
    }
    order(c, o = {}) { this.orders.push(`${ident(c)} ${o.ascending === false ? "desc" : "asc"}`); return this; }
    limit(n) { this.lim = Number(n); return this; }
    range(a, b) { this.off = Number(a); this.lim = Number(b) - Number(a) + 1; return this; }
    maybeSingle() { this.one = "maybe"; return this; }
    single() { this.one = "single"; return this; }

    where() {
      const parts = (this.pending ?? []).map(({ col, op, v }) => {
        if (op === "is") return `${ident(col)} is ${v === null ? "null" : v ? "true" : "false"}`;
        if (op === "in") {
          return v.length ? `${ident(col)}::text in (${v.map((x) => this.param(String(x))).join(",")})` : "false";
        }
        if (op === "ilike") return `${ident(col)} ilike ${this.param(v)}`;
        return `${ident(col)}::text ${op} ${this.param(String(v))}`;
      });
      for (const group of this.ors ?? []) {
        parts.push(`(${group.map(({ col, v }) => `${ident(col)}::text = ${this.param(String(v))}`).join(" or ")})`);
      }
      return parts.length ? ` where ${parts.join(" and ")}` : "";
    }

    sql() {
      const t = `public.${ident(this.table)}`;
      this.params = [];
      const list = (s) => (s === "*" ? "*" : String(s).split(",").map(ident).join(", "));
      const back = this.returning ? ` returning ${list(this.returning)}` : "";
      if (this.op === "select") {
        const order = this.orders.length ? ` order by ${this.orders.join(", ")}` : "";
        const page = `${this.lim != null ? ` limit ${this.lim}` : ""}${this.off ? ` offset ${this.off}` : ""}`;
        return `select ${list(this.cols)} from ${t}${this.where()}${order}${page}`;
      }
      if (this.op === "delete") return `delete from ${t}${this.where()}${back}`;
      const keys = Object.keys(this.values[0]);
      const cols = keys.map(ident).join(", ");
      const from = `jsonb_populate_recordset(null::${t}, ${this.param(JSON.stringify(this.values))}::text::jsonb)`;
      if (this.op === "update") return `update ${t} set (${cols}) = row(${keys.map((k) => `r.${ident(k)}`).join(", ")}) from ${from} r${this.where().replace(/"(\w+)"(::text)? /g, `${t}."$1"$2 `)}${back}`;
      const upsert = this.conflict
        ? ` on conflict (${list(this.conflict)}) do update set ${keys.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(", ")}`
        : "";
      return `insert into ${t} (${cols}) select ${cols} from ${from}${upsert}${back}`;
    }

    async exec() {
      const text = this.sql();
      const out = await run(this.who, text, this.params);
      if (out.error) return { data: null, error: out.error, count: null };
      let count = null;
      if (this.wantCount && this.op === "select") {
        this.params = [];
        const c = await run(this.who, `select count(*)::int n from public.${ident(this.table)}${this.where()}`, this.params);
        count = c.rows?.[0]?.n ?? null;
      }
      const data = JSON.parse(JSON.stringify(out.rows));
      if (this.one) {
        if (data.length > 1 || (this.one === "single" && data.length === 0)) {
          return { data: null, error: { message: "ได้มากกว่าหนึ่งแถว" }, count };
        }
        return { data: data[0] ?? null, error: null, count };
      }
      return { data, error: null, count };
    }
    then(ok, bad) { return this.exec().then(ok, bad); }
  }

  /* ── rpc() ── */
  const rpc = async (who, name, args = {}) => {
    const meta = await run({}, `
      select p.proretset, t.typtype = 'c' or p.prorettype = 'record'::regtype as composite,
             p.proargnames names,
             array(select format_type(x, null) from unnest(p.proargtypes) with ordinality u(x, i) order by i) types
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type t on t.oid = p.prorettype
       where n.nspname = 'public' and p.proname = $1
         and coalesce(p.proargnames, '{}') @> $2::text::text[]
       order by p.pronargs limit 1`,
      [name, `{${Object.keys(args).join(",")}}`]);
    const f = meta.rows?.[0];
    if (!f) return { data: null, error: { message: `ไม่มีฟังก์ชัน ${name}`, code: "PGRST202" } };
    const params = [];
    const list = Object.entries(args).map(([k, v]) => {
      const type = f.types[f.names.indexOf(k)];
      if (v === null || v === undefined) return `${ident(k)} => null::${type}`;
      params.push(typeof v === "object" ? JSON.stringify(v) : String(v));
      const p = `$${params.length}::text`;
      return `${ident(k)} => ${type.endsWith("[]")
        ? `array(select jsonb_array_elements_text(${p}::jsonb))::${type}`
        : `${p}::${type}`}`;
    });
    const call = `public.${ident(name)}(${list.join(", ")})`;
    const set = f.proretset || f.composite;
    const out = await run(who, set ? `select * from ${call}` : `select ${call} as v`, params);
    if (out.error) return { data: null, error: out.error };
    const rows = JSON.parse(JSON.stringify(out.rows));
    return { data: set ? (f.proretset ? rows : rows[0]) : rows[0]?.v ?? null, error: null };
  };

  /* ── auth ── */
  const userRow = async (id) => {
    const r = await run({}, `select id, email from auth.users where id = $1::text::uuid`, [id]);
    return r.rows?.[0] ?? null;
  };
  const checkPassword = async (email, password) => {
    const r = await run({}, `select id from auth.users
       where email = $1::text and encrypted_password = extensions.crypt($2::text, encrypted_password)`,
      [email, password]);
    return r.rows?.[0]?.id ?? null;
  };
  const setPassword = (id, password) =>
    run({}, `update auth.users set encrypted_password = extensions.crypt($1::text, extensions.gen_salt('bf', 4))
              where id = $2::text::uuid`, [password, id]);

  const authOf = (signed) => ({
    async getUser() {
      const u = signed && session.userId ? await userRow(session.userId) : null;
      return { data: { user: u ? { ...u, app_metadata: {}, user_metadata: {} } : null }, error: null };
    },
    async signInWithPassword({ email, password }) {
      const id = await checkPassword(email, password);
      if (!id) return { data: { user: null, session: null }, error: { status: 400, message: "Invalid login credentials" } };
      if (signed) session.userId = id;
      return { data: { user: { id, email } }, error: null };
    },
    async updateUser({ password }) {
      await setPassword(session.userId, password);
      return { data: {}, error: null };
    },
    admin: {
      async getUserById(id) { return { data: { user: await userRow(id) }, error: null }; },
      async updateUserById(id, v) {
        if (v.password) await setPassword(id, v.password);
        return { data: {}, error: null };
      },
      async createUser({ email, password }) {
        const r = await run({}, `insert into auth.users (id, email) values (gen_random_uuid(), $1::text) returning id`, [email]);
        if (r.error) return { data: { user: null }, error: r.error };
        await setPassword(r.rows[0].id, password);
        return { data: { user: { id: r.rows[0].id, email } }, error: null };
      },
      async deleteUser(id) {
        const r = await run({}, `delete from auth.users where id = $1::text::uuid`, [id]);
        return { data: {}, error: r.error };
      },
      async listUsers({ page = 1, perPage = 50 } = {}) {
        const r = await run({}, `select id, email from auth.users order by id limit ${Number(perPage)} offset ${(Number(page) - 1) * Number(perPage)}`);
        return { data: { users: r.rows ?? [] }, error: r.error };
      },
    },
  });

  const client = (key) => {
    const service = key === SERVICE_KEY;
    const who = () =>
      service ? { role: "service_role" }
        : session.userId ? { role: "authenticated", sub: session.userId } : { role: "anon" };
    return {
      from: (t) => new Query(who(), t),
      rpc: (name, args) => rpc(who(), name, args),
      auth: authOf(!service),
    };
  };

  globalThis.__mazFake = { client, session };
  const make = "export const NAME = (url, key) => globalThis.__mazFake.client(key);";
  return {
    session,
    client,
    stubs: {
      "@supabase/supabase-js": make.replace("NAME", "createClient"),
      "@supabase/ssr": make.replace("NAME", "createServerClient") +
        "\nexport const createBrowserClient = createServerClient;",
      "next/headers": "export const cookies = async () => ({ getAll: () => [], set: () => {} });",
    },
  };
}
