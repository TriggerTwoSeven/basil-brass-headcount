// Generates test workbooks that follow the supplied BasilBrass_Input_Template.xlsx exactly:
// sheet "Guests" (guest_id, name, email, vip) and sheet "Event" (one row, same 6 columns).
// All emails use example.com, a reserved domain, so nothing can ever reach a real person.
import ExcelJS from "exceljs";
import fs from "fs";

const OUT = "public/test-data";
const GH = ["guest_id", "name", "email", "vip"];
const EH = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];

async function write(file, { guests, event, corrupt }) {
  if (corrupt) return fs.writeFileSync(`${OUT}/${file}`, "this is not an excel file\n");
  const wb = new ExcelJS.Workbook();
  if (guests) { const ws = wb.addWorksheet("Guests"); guests.forEach((r) => ws.addRow(r)); }
  if (event) { const ws = wb.addWorksheet("Event"); event.forEach((r) => ws.addRow(r)); }
  await wb.xlsx.writeFile(`${OUT}/${file}`);
}

const slug = (n) => n.toLowerCase().replace(/[^a-z]+/g, ".");
const people = [
  ["Neha Joshi", "Yes"], ["Arjun Rao", "No"], ["Meera Kulkarni", "No"], ["Rohan Desai", "Yes"], ["Isha Patil", "No"],
  ["Kabir Shah", "No"], ["Tara Nair", "No"], ["Vikram Iyer", "No"], ["Ananya Bhat", "Yes"], ["Sameer Kulkarni", "No"],
  ["Priya Menon", "No"], ["Aditya Sharma", "No"], ["Kavya Reddy", "No"], ["Nikhil Gupta", "No"], ["Divya Singh", "No"],
];
const fullGuests = [GH, ...people.map(([n, v], i) => [`G${String(i + 1).padStart(3, "0")}`, n, `${slug(n)}@example.com`, v])];
const ev = (over = {}) => {
  const base = { event_id: "EV-02", event_name: "Annual Client Dinner", venue_capacity: 12, host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45, ...over };
  return [EH, EH.map((h) => base[h])];
};
const okG = [GH, ["G001", "Neha Joshi", "neha.joshi@example.com", "Yes"], ["G002", "Arjun Rao", "arjun.rao@example.com", "No"]];

await write("02_dinner_full_15_guests_cap12.xlsx", { guests: fullGuests, event: ev() });
await write("03_missing_guests_sheet.xlsx", { event: ev({ event_id: "EV-03" }) });
await write("04_missing_event_sheet.xlsx", { guests: okG });
await write("05_empty_guest_list.xlsx", { guests: [GH], event: ev({ event_id: "EV-05" }) });
await write("06_guest_with_no_email.xlsx", { guests: [GH, ["G001", "Neha Joshi", "", "Yes"], ["G002", "Arjun Rao", "arjun.rao@example.com", "No"]], event: ev({ event_id: "EV-06" }) });
await write("07_event_with_no_host_email.xlsx", { guests: okG, event: ev({ event_id: "EV-07", host_email: "" }) });
await write("08_duplicate_guest_id.xlsx", { guests: [GH, ["G001", "Neha Joshi", "neha.joshi@example.com", "Yes"], ["G001", "Arjun Rao", "arjun.rao@example.com", "No"]], event: ev({ event_id: "EV-08" }) });
await write("09_invalid_capacity.xlsx", { guests: okG, event: ev({ event_id: "EV-09", venue_capacity: "sixty" }) });
await write("10_bad_email_and_zero_reminder_gap.xlsx", { guests: [GH, ["G001", "Neha Joshi", "neha.joshi@@example", "Yes"]], event: ev({ event_id: "EV-10", reminder_gap_minutes: 0 }) });
await write("11_not_really_excel.xlsx", { corrupt: true });
// fast version for live demos: 1-minute window, reminders every 20 s are not possible (minutes), so use 1 and 3
await write("12_small_demo_6_guests_cap4.xlsx", {
  guests: [GH, ...people.slice(0, 6).map(([n, v], i) => [`G${String(i + 1).padStart(3, "0")}`, n, `${slug(n)}@example.com`, v])],
  event: ev({ event_id: "EV-12", venue_capacity: 4, reminder_gap_minutes: 1, rsvp_window_minutes: 3 }),
});
fs.copyFileSync("BasilBrass_Input_Template.xlsx", `${OUT}/01_template_as_given.xlsx`);

// Scripted conversation for the full dinner: capacity 12, window 45 min, reminders every 15 min.
const say = (guest, text, why) => ({ say: { guest_id: guest, text }, why });
const scenario = {
  file: "02_dinner_full_15_guests_cap12.xlsx",
  event_id: "EV-02",
  steps: [
    say("G002", "Yes, will bring my wife, she is vegetarian", "accept + 1 plus-one + dietary"),
    say("G003", "maybe, let me check", "unclear -> one clarification email"),
    say("G005", "Sorry, I cannot attend", "decline -> no reminders ever"),
    say("G006", "haan aa raha hu, 2 friends bhi aa rahe hain, one is jain", "Hinglish + 2 plus-ones + dietary"),
    say("G007", "Please don't email me again.", "do-not-contact -> suppressed"),
    say("G008", "Yes! We are three people. No dairy please", "party of 3 + dietary"),
    say("G001", "Count me in, with my husband", "VIP accepts with 1 plus-one"),
    { advance: 16, why: "t+16 min: first reminders go to guests who have not replied" },
    say("G003", "still not sure, will try", "still unclear after clarification -> counted as not attending"),
    say("G010", "Yes", "plain accept"),
    say("G011", "Yes, bringing 2 colleagues", "party of 3 will not fit -> waitlist"),
    say("G012", "Yes, I am vegan", "takes the last seat if no VIP displaces it"),
    { advance: 16, why: "t+32 min: second (and last) reminders" },
    say("G009", "Yes, we are four people", "VIP replies LATE with a party of 4 -> bumps earlier non-VIPs"),
    say("G013", "I might come", "unclear, then silence -> NO_REPLY"),
    { advance: 14, why: "t+46 min: window closes -> escalation for silent VIP G004, final report, waitlist notices" },
    say("G014", "Yes, I'll be there", "reply AFTER close -> stored, not counted, report unchanged"),
  ],
  expect_final: [
    "G001 | ATTENDING | 2", "G002 | ATTENDING | 2", "G003 | NO_REPLY | 0", "G004 | NO_REPLY | 0", "G005 | DECLINED | 0",
    "G006 | ATTENDING | 3", "G007 | DECLINED | 0", "G008 | WAITLISTED | 0", "G009 | ATTENDING | 4", "G010 | ATTENDING | 1",
    "G011 | WAITLISTED | 0", "G012 | WAITLISTED | 0", "G013 | NO_REPLY | 0", "G014 | NO_REPLY | 0", "G015 | NO_REPLY | 0",
  ],
};
fs.writeFileSync("test-data/scenarios/full-dinner.json", JSON.stringify(scenario, null, 2));
console.log("wrote", fs.readdirSync(OUT).length, "workbooks + 1 scenario");
