const base = "http://localhost:3001/api/v1";

async function post(path, body, token) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const first = await post("/analyze", { text: "I don't want any login. Just 3 pages.", redacted: false });
if (first.status !== 200) {
  console.log("analyze failed", first.status, first.data);
  process.exit(1);
}
const brief = first.data;
const path = `/briefs/${brief.briefId}/reconcile`;
const reply = { replyText: "Customers should log in to see orders." };

console.log("good", JSON.stringify(await post(path, reply, brief.accessToken), null, 2));
console.log("no token", (await post(path, reply)).status);
console.log("wrong token", (await post(path, reply, "wrong")).status);
console.log("empty reply", (await post(path, { replyText: "" }, brief.accessToken)).status);
console.log("unknown brief", (await post("/briefs/nope/reconcile", reply, brief.accessToken)).status);
console.log("brief id", brief.briefId);
