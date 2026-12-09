import { describe, expect, it } from "vitest";
import { buildRawMail } from "./mime.js";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

describe("buildRawMail", () => {
  it("answers in the same conversation when it names the mail it replies to", () => {
    const raw = decode(buildRawMail({ from: "owner@example.com", to: ["ana@acme.io"], subject: "Re: Hi", body: "Hola", inReplyTo: "<m1@acme.io>", threadId: "t1" }));

    expect(raw).toContain("In-Reply-To: <m1@acme.io>\r\nReferences: <m1@acme.io>\r\n");
    expect(raw).not.toContain("t1");
  });

  it("starts a new conversation otherwise", () => {
    expect(decode(buildRawMail({ from: "owner@example.com", to: ["ana@acme.io"], subject: "Hi", body: "Hola" }))).not.toContain("In-Reply-To");
  });
});
