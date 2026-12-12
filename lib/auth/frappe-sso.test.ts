import { describe, expect, it } from "vitest";
import { frappeOAuthSettings, frappeProfileEmail, mapFrappeProfile, validateFrappeUserInfo } from "./frappe-sso";

describe("frappeOAuthSettings", () => {
  const complete = {
    FRAPPE_OAUTH_BASE_URL: "https://desk.example.com/",
    FRAPPE_OAUTH_CLIENT_ID: "id",
    FRAPPE_OAUTH_CLIENT_SECRET: "secret",
  };

  it("is off unless every value is present", () => {
    expect(frappeOAuthSettings({})).toBeNull();
    expect(frappeOAuthSettings({ FRAPPE_OAUTH_BASE_URL: complete.FRAPPE_OAUTH_BASE_URL })).toBeNull();
    expect(frappeOAuthSettings({ ...complete, FRAPPE_OAUTH_CLIENT_SECRET: "" })).toBeNull();
  });

  it("normalises the base URL", () => {
    expect(frappeOAuthSettings(complete)).toEqual({
      baseUrl: "https://desk.example.com",
      clientId: "id",
      clientSecret: "secret",
    });
  });
});

describe("frappeProfileEmail", () => {
  it("accepts only an explicitly verified address", () => {
    expect(frappeProfileEmail({ email: "a@example.com", email_verified: true })).toBe("a@example.com");
    expect(frappeProfileEmail({ email: "A@Example.com ", email_verified: "true" })).toBe("a@example.com");
  });

  it("never trusts an unverified or unstated address", () => {
    expect(frappeProfileEmail({ email: "a@example.com" })).toBeNull();
    expect(frappeProfileEmail({ email: "a@example.com", email_verified: false })).toBeNull();
    expect(frappeProfileEmail({ email_verified: true })).toBeNull();
  });
});

describe("mapFrappeProfile", () => {
  it("maps the address only when verified", () => {
    expect(mapFrappeProfile({ email: "a@example.com", email_verified: true, name: "A" })).toEqual({
      email: "a@example.com",
      emailVerified: true,
      name: "A",
    });
    expect(mapFrappeProfile({ email: "a@example.com", email_verified: false, name: "A" })).toEqual({
      emailVerified: false,
      name: "A",
    });
  });
});

describe("validateFrappeUserInfo", () => {
  it("ignores other providers", () => {
    expect(validateFrappeUserInfo({ method: "oauth", oauth: { providerId: "google" } })).toBeUndefined();
  });

  it("rejects an unverified Frappe identity before create or link", () => {
    expect(
      validateFrappeUserInfo({ method: "oauth", oauth: { providerId: "frappe", profile: { email: "a@example.com" } } }),
    ).toMatchObject({ error: "email_not_verified" });
  });

  it("allows a verified Frappe identity", () => {
    expect(
      validateFrappeUserInfo({
        method: "oauth",
        oauth: { providerId: "frappe", profile: { email: "a@example.com", email_verified: true } },
      }),
    ).toBeUndefined();
  });
});
