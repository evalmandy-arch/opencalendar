import { describe, expect, it } from "vitest";
import {
  frappeOAuthSettings,
  frappeProfileEmail,
  isSuiteAdmin,
  mapFrappeProfile,
  validateFrappeUserInfo,
} from "./frappe-sso";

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

  it("normalises the base URL and pins the issuer to it", () => {
    expect(frappeOAuthSettings(complete)).toEqual({
      baseUrl: "https://desk.example.com",
      issuer: "https://desk.example.com",
      clientId: "id",
      clientSecret: "secret",
    });
  });

  it("rejects an issuer on another host: one provider per instance", () => {
    expect(frappeOAuthSettings({ ...complete, FRAPPE_OAUTH_ISSUER: "https://other.example.com" })).toBeNull();
    expect(
      frappeOAuthSettings({ ...complete, FRAPPE_OAUTH_ISSUER: "https://desk.example.com/tenant" }),
    ).toMatchObject({ issuer: "https://desk.example.com" });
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
      role: "user",
      name: "A",
    });
    expect(mapFrappeProfile({ email: "a@example.com", email_verified: false, name: "A" })).toEqual({
      emailVerified: false,
      role: "user",
      name: "A",
    });
  });

  it("takes the administrator role from the suite role claim", () => {
    expect(isSuiteAdmin({ roles: ["System Manager"] })).toBe(true);
    expect(isSuiteAdmin({ roles: ["Employee"] })).toBe(false);
    expect(isSuiteAdmin({})).toBe(false);
    expect(mapFrappeProfile({ email: "a@example.com", email_verified: true, roles: ["System Manager"] })).toMatchObject({
      role: "admin",
    });
  });
});

describe("validateFrappeUserInfo", () => {
  const issuer = "https://desk.example.com";
  const verified = { sub: "user-1", email: "a@example.com", email_verified: true };

  it("ignores other providers", () => {
    expect(validateFrappeUserInfo({ method: "oauth", oauth: { providerId: "google" } }, issuer)).toBeUndefined();
  });

  it("rejects an unverified Frappe identity before create or link", () => {
    expect(
      validateFrappeUserInfo(
        { method: "oauth", oauth: { providerId: "frappe", profile: { ...verified, email_verified: false } } },
        issuer,
      ),
    ).toMatchObject({ error: "email_not_verified" });
  });

  it("rejects a profile with no stable subject", () => {
    expect(
      validateFrappeUserInfo(
        { method: "oauth", oauth: { providerId: "frappe", profile: { ...verified, sub: null } } },
        issuer,
      ),
    ).toMatchObject({ error: "missing_subject" });
  });

  it("rejects a profile issued by another suite", () => {
    expect(
      validateFrappeUserInfo(
        { method: "oauth", oauth: { providerId: "frappe", profile: { ...verified, iss: "https://other.example.com" } } },
        issuer,
      ),
    ).toMatchObject({ error: "issuer_mismatch" });
  });

  it("allows a verified Frappe identity from this issuer", () => {
    expect(
      validateFrappeUserInfo({ method: "oauth", oauth: { providerId: "frappe", profile: verified } }, issuer),
    ).toBeUndefined();
    expect(
      validateFrappeUserInfo(
        { method: "oauth", oauth: { providerId: "frappe", profile: { ...verified, iss: issuer } } },
        issuer,
      ),
    ).toBeUndefined();
  });
});
