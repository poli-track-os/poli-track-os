import http from "node:http";

const serverId = "PoliTrackConformance01";
const baseHeaders = {
  "Content-Type": "application/json",
  "Zotero-API-Version": "3",
  "Zotero-Server-ID": serverId,
  "Zotero-Schema-Version": "42",
  "Last-Modified-Version": "17",
};
const parent = {
  key: "ITEM2345",
  version: 7,
  citation: "<span>Reporter &amp; Registry</span>",
  data: {
    key: "ITEM2345",
    version: 7,
    itemType: "report",
    title: "Official ownership filing",
    creators: [{ creatorType: "author", name: "Commercial Register" }],
    abstractNote: "The filing records an officer appointment.",
    date: "2026-08-03",
    url: "https://registry.example.test/filing/42",
    accessDate: "2026-08-03T18:00:00Z",
    language: "en",
    tags: [{ tag: "ownership" }],
    collections: ["ABCD2345"],
    dateModified: "2026-08-03T18:00:00Z",
  },
};

function send(response, status, value) {
  response.writeHead(status, baseHeaders);
  response.end(JSON.stringify(value));
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1:23119");
  process.stdout.write(`${JSON.stringify({ event: "zotero_request", method: request.method, path: url.pathname })}\n`);
  if (request.method !== "GET") return send(response, 405, { error: "read-only conformance server" });
  if (url.pathname === "/api/") return send(response, 200, { version: "conformance" });
  if (url.pathname === "/api/users/0/collections") return send(response, 200, [{
    key: "ABCD2345",
    version: 4,
    data: { key: "ABCD2345", version: 4, name: "Official filings", parentCollection: false },
  }]);
  if (url.pathname === "/api/users/0/collections/ABCD2345/items/top") return send(response, 200, [parent]);
  if (url.pathname === "/api/users/0/items/ITEM2345") return send(response, 200, parent);
  if (url.pathname === "/api/users/0/items/ITEM2345/children") return send(response, 200, [{
    key: "FILE2345",
    version: 8,
    data: {
      key: "FILE2345", version: 8, itemType: "attachment", title: "Registry filing.pdf",
      contentType: "application/pdf", filename: "filing.pdf", linkMode: "imported_file",
    },
  }]);
  if (url.pathname === "/api/users/0/items/FILE2345/fulltext") return send(response, 200, {
    content: "Registry row 42 records the exact officer appointment.", indexedPages: 1, totalPages: 1,
  });
  return send(response, 404, { error: "not found" });
});

server.listen(23119, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({ event: "zotero_conformance_ready", origin: "http://127.0.0.1:23119" })}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
