import { describe, it, expect } from "vitest";
import { findExistingRecipient, firstUsable, phoneKey, emailKey } from "@/lib/contactPicker";

const rows = [
  { id: "a", email: "Pat@Example.com", phone: null },
  { id: "b", email: null, phone: "(760) 219-5213" },
  { id: "c", email: "sam@example.com", phone: "612-555-0100" },
];

describe("contact duplicate matching", () => {
  it("treats the same number in different formats as one number", () => {
    expect(phoneKey("(760) 219-5213")).toBe(phoneKey("760-219-5213"));
    expect(phoneKey("+1 760-219-5213")).toBe(phoneKey("760-219-5213"));
    expect(findExistingRecipient(rows, { phone: "+1 760-219-5213" })?.id).toBe("b");
  });

  it("does not match different numbers", () => {
    expect(findExistingRecipient(rows, { phone: "760-219-5214" })).toBeNull();
  });

  it("matches emails regardless of case and spaces", () => {
    expect(emailKey("  PAT@example.COM ")).toBe(emailKey("pat@example.com"));
    expect(findExistingRecipient(rows, { email: " pat@EXAMPLE.com" })?.id).toBe("a");
  });

  it("checks email before phone", () => {
    expect(findExistingRecipient(rows, { email: "sam@example.com", phone: "760-219-5213" })?.id).toBe("c");
  });
});

describe("firstUsable", () => {
  it("skips an incomplete email and a phone with no digits", () => {
    expect(firstUsable({ emails: ["pat@example", "pat@example.com"], phones: ["n/a", "760-219-5213"] })).toEqual({
      email: "pat@example.com",
      phone: "760-219-5213",
    });
  });
});
