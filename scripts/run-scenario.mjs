// Runs a scripted scenario against a running server and checks the final report.
// usage: node scripts/run-scenario.mjs [baseUrl] [scenarioFile]
// The server needs ALLOW_TIME_TRAVEL=1 (the dev launch config sets it) so the demo clock can jump.
import fs from "fs";

const base = process.argv[2] ?? "http://localhost:3100";
const sc = JSON.parse(fs.readFileSync(process.argv[3] ?? "test-data/scenarios/full-dinner.json", "utf8"));
const j = async (path, init) => { const r = await fetch(base + path, init); return { status: r.status, data: await r.json().catch(() => null) }; };
const post = (path, body) => j(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const fd = new FormData();
fd.append("file", new Blob([fs.readFileSync(`public/test-data/${sc.file}`)]), sc.file);
const up = await j("/api/events", { method: "POST", body: fd });
if (!up.data?.ok) { console.log("Upload failed:", up.status, JSON.stringify(up.data)); process.exit(1); }
console.log(`Uploaded ${sc.file}: ${up.data.guests} guests, window closes ${up.data.close_at}\n`);

for (const st of sc.steps) {
  if (st.say) {
    const r = await post(`/api/events/${sc.event_id}/replies`, st.say);
    const d = r.data;
    console.log(`${st.say.guest_id} says "${st.say.text}"\n   -> read as ${d.interpretation?.intent} (+${d.interpretation?.plus_ones}) via ${d.interpretation?.source}${d.interpretation?.provider ? "/" + d.interpretation.provider : ""}; ${d.effect}\n   [${st.why}]`);
  } else {
    await post(`/api/events/${sc.event_id}/advance`, { minutes: st.advance });
    console.log(`\n== clock +${st.advance} min: ${st.why}\n`);
  }
}

const mail = (await j(`/api/events/${sc.event_id}/outbox`)).data.emails;
const count = {}; for (const m of mail) count[m.kind] = (count[m.kind] ?? 0) + 1;
console.log("\nEmails created:", JSON.stringify(count));
const fin = mail.find((m) => m.kind === "final");
console.log("\n" + fin.subject + " -> " + fin.to + "\n" + fin.body + "\n");
const got = fin.body.split("\n").filter((l) => /^G\d+ \| /.test(l));
const bad = sc.expect_final.filter((l, i) => got[i] !== l);
console.log(bad.length ? `MISMATCH on ${bad.length} line(s):\n` + bad.map((l) => "  expected " + l + "  got " + got[sc.expect_final.indexOf(l)]).join("\n") : `Final report matches all ${sc.expect_final.length} expected lines.`);
for (const k of ["escalation", "waitlist", "clarification"]) console.log(k + ":", mail.filter((m) => m.kind === k).map((m) => m.subject.replace(/^\[[^\]]+\] /, "") + " -> " + m.to).join(" | ") || "none");
const reminders = mail.filter((m) => m.kind === "reminder"); const perGuest = {};
for (const m of reminders) perGuest[m.guest_id] = (perGuest[m.guest_id] ?? 0) + 1;
console.log("reminders per guest:", JSON.stringify(perGuest));
process.exit(bad.length ? 2 : 0);
