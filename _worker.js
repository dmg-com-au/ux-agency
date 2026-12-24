// UX Agency: Cloudflare Pages "advanced mode" worker (_worker.js)
// POST /api/contact | /api/brief | /api/newsletter  -> save in D1 (binding DB) + email notification
// POST /api/client-error (204) | GET /api/health. Everything else = static files (env.ASSETS).
import { connect } from "cloudflare:sockets";

const CORS = {}; // (empty in Pages mode; the standalone-Worker build fills this)
const J = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS } });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stripTags = (s) => String(s ?? "").replace(/<[^>]*>/g, "").replace(/\s+$/g, "").replace(/^\s+/g, "");
const clean = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

const NAME_OK = /^\p{L}[\p{L}\p{M}' .\-]{1,59}$/u;
const EMAIL_OK = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;
const isEmail = (e) => e.length <= 254 && !/\.\./.test(e) && EMAIL_OK.test(e);

/* ---------------- D1 ---------------- */
const SCHEMA = `CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('contact','brief','newsletter')),
  name TEXT, email TEXT NOT NULL, phone TEXT, organization TEXT, message TEXT,
  page TEXT, ip TEXT, user_agent TEXT,
  email_sent INTEGER NOT NULL DEFAULT 0, email_error TEXT, mc_status TEXT, mc_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;
let schemaReady = false;
async function ensureSchema(env) {
  if (!env.DB) throw new Error("D1 binding 'DB' is missing (Pages > Settings > Bindings > D1 database > variable name DB)");
  if (!schemaReady) { await env.DB.prepare(SCHEMA).run(); schemaReady = true; }   // no-op once the table exists (schema.sql)
}

/* ---------------- Email ---------------- */
// Minimal SMTP client over Workers TCP sockets (implicit TLS, port 465) – same method the old PHPMailer used (Gmail).
async function smtpSend(env, { to, from, fromName, subject, html, text, replyTo }, connectFn = connect) {
  const host = env.SMTP_HOST || "smtp.gmail.com";
  const port = Number(env.SMTP_PORT || 465);
  const user = env.SMTP_USER, pass = env.SMTP_PASS;
  const socket = connectFn({ hostname: host, port }, { secureTransport: port === 465 ? "on" : "starttls", allowHalfOpen: false });
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  const enc = new TextEncoder(), dec = new TextDecoder();
  let buf = "";
  const readReply = async () => {
    for (;;) {
      const lines = buf.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) { // final line of a (multi-line) reply
          const reply = lines.slice(0, i + 1).join("\n");
          buf = lines.slice(i + 1).join("\r\n");
          return { code: Number(lines[i].slice(0, 3)), text: reply };
        }
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("SMTP connection closed: " + buf.slice(0, 200));
      buf += dec.decode(value, { stream: true });
    }
  };
  const cmd = async (line, ok) => {
    if (line !== null) await writer.write(enc.encode(line + "\r\n"));
    const r = await readReply();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code} after '${line === null ? "connect" : line.startsWith("AUTH") || line === btoa(user) || line === btoa(pass) ? "AUTH" : line.slice(0, 30)}': ${r.text.slice(0, 200)}`);
    return r;
  };
  const b64utf8 = (s) => { const b = enc.encode(s); let bin = ""; for (const c of b) bin += String.fromCharCode(c); return btoa(bin); };
  const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64utf8(s)}?=`);
  try {
    await cmd(null, [220]);
    await cmd("EHLO uxagency.com.au", [250]);
    if (port !== 465 && port !== 25) { /* STARTTLS path */
      await cmd("STARTTLS", [220]);
      reader.releaseLock(); writer.releaseLock();
      const tls = socket.startTls();
      reader = tls.readable.getReader(); writer = tls.writable.getWriter(); buf = "";
      await cmd("EHLO uxagency.com.au", [250]);
    }
    if (user && pass) {
      await cmd("AUTH LOGIN", [334]);
      await cmd(btoa(user), [334]);
      await cmd(btoa(pass), [235]);
    }
    await cmd(`MAIL FROM:<${from}>`, [250]);
    for (const t of to) await cmd(`RCPT TO:<${t}>`, [250, 251]);
    await cmd("DATA", [354]);
    const boundary = "b" + crypto.randomUUID().replace(/-/g, "");
    const wrap = (s) => (s.match(/.{1,76}/gs) || [""]).join("\r\n");
    const msg = [
      `From: ${encHeader(fromName)} <${from}>`,
      `To: ${to.join(", ")}`,
      replyTo ? `Reply-To: ${replyTo}` : null,
      `Subject: ${encHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@uxagency.com.au>`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap(b64utf8(text)),
      `--${boundary}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap(b64utf8(html)),
      `--${boundary}--`,
    ].filter((l) => l !== null).join("\r\n");
    await writer.write(enc.encode(msg + "\r\n.\r\n"));
    const r = await readReply();
    if (r.code !== 250) throw new Error("SMTP DATA rejected: " + r.text.slice(0, 200));
    try { await writer.write(enc.encode("QUIT\r\n")); } catch {}
  } finally {
    try { await socket.close(); } catch {}
  }
}

async function sendMail(env, { subject, text, html, replyTo }, connectFn) {
  const to = (env.NOTIFY_TO || env.TO_EMAIL || "hello@UXagency.com.au").split(",").map((s) => s.trim()).filter(Boolean);
  const from = env.MAIL_FROM || env.FROM_EMAIL || env.SMTP_USER || "no-reply@uxagency.com.au";
  const fromName = env.MAIL_FROM_NAME || "UX Agency Website";
  const p = { to, from, fromName, subject, text, html, replyTo };
  if (env.SMTP_USER && env.SMTP_PASS) return smtpSend(env, p, connectFn);          // 1) Gmail/any SMTP (like the old PHP)
  if (env.RESEND_API_KEY) {                                                          // 2) Resend
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${from}>`, to, subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }
  if (env.EMAIL && typeof env.EMAIL.send === "function") {                           // 3) Cloudflare send_email binding
    return env.EMAIL.send({ to: to.length === 1 ? to[0] : to, from, subject, text, html, ...(replyTo ? { replyTo } : {}) });
  }
  throw new Error("No email provider configured. Set SMTP_USER + SMTP_PASS (secrets), or RESEND_API_KEY.");
}


/* ---------------- Mailchimp ---------------- */
async function md5hex(s) {
  const d = await crypto.subtle.digest("MD5", new TextEncoder().encode(s));   // Workers support MD5 in WebCrypto
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Adds/updates the person in the Mailchimp audience (PUT = create or update) and tags where they came from.
async function mailchimpSync(env, kind, f, optin) {
  if (!env.MC_API_KEY || !env.MC_AUDIENCE_ID) return { status: "not configured" };
  if (kind !== "newsletter" && env.MC_REQUIRE_CONSENT !== "0" && !optin) return { status: "skipped (no consent ticked)" };
  const dc = env.MC_SERVER_PREFIX || String(env.MC_API_KEY).split("-")[1];
  if (!dc) throw new Error("Mailchimp server prefix missing: set MC_SERVER_PREFIX (e.g. us21)");
  const email = f.email.trim().toLowerCase();
  const url = `https://${dc}.api.mailchimp.com/3.0/lists/${encodeURIComponent(env.MC_AUDIENCE_ID)}/members/${await md5hex(email)}`;
  const headers = { Authorization: "Basic " + btoa("uxagency:" + env.MC_API_KEY), "content-type": "application/json" };
  const parts = (f.name || "").trim().split(/\s+/).filter(Boolean);
  const merge = {};
  if (parts[0]) merge.FNAME = parts[0];
  if (parts.length > 1) merge.LNAME = parts.slice(1).join(" ");
  if (f.phone) merge.PHONE = f.phone;
  if (f.organization) merge.COMPANY = f.organization;
  const base = { email_address: email, status_if_new: env.MC_DOUBLE_OPT_IN === "1" ? "pending" : "subscribed" };
  const put = (m) => fetch(url, { method: "PUT", headers, body: JSON.stringify({ ...base, merge_fields: m }) });
  let r = await put(merge), note = "";
  if (r.status === 400 && (merge.PHONE || merge.COMPANY)) {   // phone format / missing COMPANY field: retry with the basics so the contact is still added
    const basic = { ...merge }; delete basic.PHONE; delete basic.COMPANY;
    const r2 = await put(basic);
    if (r2.ok) { r = r2; note = " (phone/organisation not saved: check the audience fields in Mailchimp)"; }
  }
  if (!r.ok) throw new Error(`Mailchimp ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const member = await r.json().catch(() => ({}));
  const tag = { newsletter: env.MC_TAG_NEWSLETTER || "Website - Newsletter", contact: env.MC_TAG_CONTACT || "Website - Contact", brief: env.MC_TAG_BRIEF || "Website - Brief" }[kind];
  const t = await fetch(url + "/tags", { method: "POST", headers, body: JSON.stringify({ tags: [{ name: tag, status: "active" }] }) });
  if (!t.ok) throw new Error(`Mailchimp tag ${t.status}: ${(await t.text()).slice(0, 200)}`);
  return { status: (member.status || "ok") + note };
}

/* ---------------- Request handling ---------------- */
async function readBody(request) {
  const type = request.headers.get("content-type") || "";
  const raw = {};
  if (type.includes("application/json")) {
    const b = await request.json();
    for (const [k, v] of Object.entries(b || {})) raw[k] = String(v ?? "");
  } else {
    const fd = await request.formData();
    for (const [k, v] of fd.entries()) if (typeof v === "string") raw[k] = v;
  }
  return { raw, isForm: !type.includes("application/json") };
}

const REDIRECTS = { // same destinations the old PHP used
  contact: { ok: "/contact/?sent=1", err: "/contact/?error=missing", rate: "/contact/?error=ratelimit" },
  brief: { ok: "/brief/?sent=1", err: "/brief/?error=missing", rate: "/brief/?error=ratelimit" },
  newsletter: { ok: "/?subscribed=1", err: "/?error=invalid_email", rate: "/?error=ratelimit" },
};

function validate(kind, f) {
  if (kind === "newsletter") return isEmail(f.email) ? "" : "Please enter a valid email address.";
  if (!f.name) return "Please enter your name.";
  if (/\d/.test(f.name) || !NAME_OK.test(f.name)) return "Please enter a valid name (letters only).";
  if (!isEmail(f.email)) return "Please enter a valid email address.";
  if (kind === "brief" && !f.phone) return "Please enter your phone number.";
  if (f.phone) {
    if (!/^\+?[0-9\s\-().]+$/.test(f.phone) || f.phone.replace(/\D/g, "").length < 8 || f.phone.replace(/\D/g, "").length > 15) return "Please enter a valid phone number.";
  }
  if (f.organization.length > 120) return "Organisation name is too long.";
  if (f.message.length > 2000) return "Message must be 2000 characters or less.";
  return "";
}

async function handleSubmission(request, env, kind) {
  const redirect = (key) => new Response(null, { status: 303, headers: { Location: (env.SITE_URL || "") + REDIRECTS[kind][key] } });
  let parsed;
  try { parsed = await readBody(request); } catch { return J({ error: "Invalid request." }, 400); }
  const wantsHtml = parsed.isForm && (request.headers.get("accept") || "").includes("text/html");
  const fail = (status, msg, key) => (wantsHtml ? redirect(key) : J({ error: msg }, status));

  if (parsed.raw.website_url) return wantsHtml ? redirect("ok") : J({ ok: true, notified: true }); // honeypot
  const f = {
    name: stripTags(parsed.raw.name).slice(0, 100), email: stripTags(parsed.raw.email).slice(0, 254),
    phone: stripTags(parsed.raw.phone).slice(0, 30), organization: stripTags(parsed.raw.organization).slice(0, 200),
    message: stripTags(parsed.raw.message).slice(0, 5000),
  };
  const optin = /^(1|yes|on|true|y)$/i.test(String(parsed.raw.marketing_optin || ""));
  const bad = validate(kind, f);
  if (bad) return fail(400, bad, "err");

  const ip = request.headers.get("cf-connecting-ip") || "";
  const ua = (request.headers.get("user-agent") || "").slice(0, 200);
  const page = stripTags(parsed.raw.page || new URL(request.url).pathname).slice(0, 250);

  let id;
  try {
    await ensureSchema(env);
    if (ip) { // 6 submissions / 10 min / IP, same as the old PHP rate limit
      const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM submissions WHERE ip = ? AND created_at > datetime('now','-10 minutes')").bind(ip).first();
      if (c && c.n >= 6) return fail(429, "Too many submissions. Please try again in a few minutes.", "rate");
    }
    const r = await env.DB.prepare("INSERT INTO submissions (type,name,email,phone,organization,message,page,ip,user_agent) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(kind, f.name || null, f.email, f.phone || null, f.organization || null, f.message || null, page, ip || null, ua || null).run();
    id = r && r.meta && r.meta.last_row_id;
  } catch (e) {
    console.error("D1 error:", e && e.message || e);
    return fail(500, "Sorry, we couldn't save your message. Please try again later." + (env.DEBUG === "1" ? " [" + (e.message || e) + "]" : ""), "err");
  }

  const label = kind === "brief" ? "New project brief" : kind === "newsletter" ? "New newsletter subscriber" : "Website contact enquiry";
  const subject = kind === "brief" ? `New Project Brief from ${f.name}` : kind === "newsletter" ? `New Newsletter Subscriber: ${f.email}` : `Website Contact Enquiry from ${f.name}`;
  const rows = [["Name", f.name], ["Email", f.email], ["Phone", f.phone], ["Organisation", f.organization], ["Message", f.message], ["Newsletter opt-in", kind !== "newsletter" && optin ? "Yes" : ""], ["Page", page], ["IP", ip]].filter(([, v]) => v);
  const text = `${label}\n\n` + rows.map(([k, v]) => `${k}: ${v}`).join("\n");
  const html = `<h2>${esc(label)}</h2><table cellpadding="6" style="border-collapse:collapse">` +
    rows.map(([k, v]) => `<tr><td style="border:1px solid #ddd"><b>${k}</b></td><td style="border:1px solid #ddd">${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("") + "</table>";

  let notified = false, mailError = "";
  try {
    await Promise.race([
      sendMail(env, { subject: clean(subject), text, html, replyTo: isEmail(f.email) ? f.email : undefined }, env.__connect),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Email timed out after 15s")), 15000)),
    ]);
    notified = true;
  } catch (e) { mailError = String((e && e.message) || e); console.error("Email failed:", mailError); }
  try {
    if (id) await env.DB.prepare("UPDATE submissions SET email_sent = ?, email_error = ? WHERE id = ?").bind(notified ? 1 : 0, notified ? null : mailError.slice(0, 500), id).run();
  } catch (e) { console.error("D1 update failed:", e && e.message || e); }

  let mcStatus = "", mcError = "";
  if (env.MC_API_KEY && env.MC_AUDIENCE_ID) {
    try {
      const res = await Promise.race([
        mailchimpSync(env, kind, f, optin),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Mailchimp timed out after 10s")), 10000)),
      ]);
      mcStatus = res.status;
    } catch (e) { mcStatus = "error"; mcError = String((e && e.message) || e).slice(0, 500); console.error("Mailchimp failed:", mcError); }
    try {
      if (id) await env.DB.prepare("UPDATE submissions SET mc_status = ?, mc_error = ? WHERE id = ?").bind(mcStatus, mcError || null, id).run();
    } catch (e) { console.error("D1 mailchimp update failed (run schema-update-mailchimp.sql once):", e && e.message || e); }
  }

  if (wantsHtml) return redirect("ok");
  const out = { ok: true, notified };
  if (!notified && env.DEBUG === "1") out.mailError = mailError;
  if (env.DEBUG === "1" && mcStatus) { out.mailchimp = mcStatus; if (mcError) out.mailchimpError = mcError; }
  return J(out);
}

async function api(request, env, path) {
  path = path.replace(/\/+$/, "");
  if (path === "/api/health") {
    const r = { worker: "ok", d1_binding: !!env.DB, d1_table: null,
      email_provider: env.SMTP_USER && env.SMTP_PASS ? "smtp" : env.RESEND_API_KEY ? "resend" : env.EMAIL ? "send_email-binding" : "none",
      notify_to: env.NOTIFY_TO || env.TO_EMAIL || "(default hello@UXagency.com.au)",
      mailchimp: env.MC_API_KEY && env.MC_AUDIENCE_ID ? "configured" : "not configured" };
    if (env.DB) { try { await env.DB.prepare(SCHEMA).run(); const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM submissions").first(); r.d1_table = "ok"; r.rows = c.n; } catch (e) { r.d1_table = "ERROR: " + (e.message || e); } }
    return J(r);
  }
  if (path === "/api/client-error") { // replaces includes/log-client-error.php (visible in Workers real-time logs)
    if (request.method !== "POST") return J({ error: "Method not allowed" }, 405);
    try { const t = (await request.text()).slice(0, 1000); console.warn("client-error:", t); } catch {}
    return new Response(null, { status: 204, headers: CORS });
  }
  const kind = { "/api/contact": "contact", "/api/brief": "brief", "/api/newsletter": "newsletter" }[path];
  if (!kind) return J({ error: "Not found" }, 404);
  if (request.method !== "POST") return J({ error: "Method not allowed" }, 405);
  return handleSubmission(request, env, kind);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env, url.pathname); }
      catch (e) { return J({ error: "Server error", detail: env.DEBUG === "1" ? String(e.message || e) : undefined }, 500); }
    }
    return env.ASSETS.fetch(request);
  },
};
