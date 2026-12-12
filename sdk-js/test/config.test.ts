import { describe, expect, it, vi } from "vitest";
import {
  checkAppURL,
  checkConfig,
  defaultHub,
  readConfig,
} from "../src/config.js";
import { ConfigError, koopla } from "../src/index.js";
import { catchError } from "./support/app.js";

const env = {
  KOOPLA_TOKEN: "kpl_env",
  KOOPLA_HUB: "https://hub.env.example",
  KOOPLA_APP_URL: "https://app.env.example/koopla",
};

describe("readConfig", () => {
  it("takes each setting from the option first", () => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    const config = readConfig(
      {
        name: "shop",
        manifest: { app: "shop" },
        hub: "https://hub.option.example",
        token: "kpl_option",
        url: "https://app.option.example/koopla",
        logger,
      },
      env,
    );

    expect(config).toEqual({
      name: "shop",
      manifest: { app: "shop" },
      hub: "https://hub.option.example",
      hubFromDefault: false,
      token: "kpl_option",
      url: "https://app.option.example/koopla",
      logger,
    });
  });

  it("falls back to the environment", () => {
    const config = readConfig({ name: "shop" }, env);

    expect(config).toMatchObject({
      hub: "https://hub.env.example",
      hubFromDefault: false,
      token: "kpl_env",
      url: "https://app.env.example/koopla",
      manifest: undefined,
    });
  });

  it("falls back to the defaults, and console for logs", () => {
    const config = readConfig({ name: "shop" }, {});

    expect(config).toMatchObject({
      hub: defaultHub,
      hubFromDefault: true,
      token: undefined,
      url: undefined,
      logger: console,
    });
    expect(defaultHub).toBe("http://localhost:7400");
  });

  it("treats an empty variable as unset", () => {
    const config = readConfig(
      { name: "shop" },
      { KOOPLA_TOKEN: "", KOOPLA_HUB: "", KOOPLA_APP_URL: "" },
    );

    expect(config).toMatchObject({
      hub: defaultHub,
      token: undefined,
      url: undefined,
    });
  });

  it("works without process", () => {
    const config = readConfig({ name: "shop", token: "kpl_option" }, undefined);

    expect(config).toMatchObject({ hub: defaultHub, token: "kpl_option" });
  });
});

describe("checkConfig", () => {
  const base = readConfig({ name: "shop", token: "kpl_t" }, {});

  it("returns the hub as a URL and the token", () => {
    expect(
      checkConfig({ ...base, url: "https://shop.example/koopla" }),
    ).toEqual({
      hub: new URL(defaultHub),
      token: "kpl_t",
    });
  });

  it.each(["localhost:7400", "ftp://hub.example", "/relative"])(
    "refuses a hub of %s",
    (value) => {
      const error = catchError(() => checkConfig({ ...base, hub: value }));

      expect(error).toBeInstanceOf(ConfigError);
      expect(error).toMatchObject({ code: "config_invalid", setting: "hub" });
    },
  );

  it("leaves the app's URL to checkAppURL", () => {
    expect(() =>
      checkConfig({ ...base, url: "shop.example/koopla" }),
    ).not.toThrow();
  });

  it("refuses a missing token, naming KOOPLA_TOKEN", () => {
    const error = catchError(() => checkConfig({ ...base, token: undefined }));

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "token" });
    expect((error as Error).message).toContain("KOOPLA_TOKEN");
  });
});

describe("checkAppURL", () => {
  it("returns an absolute http: or https: URL, or none", () => {
    expect(checkAppURL("https://shop.example/koopla")).toBe(
      "https://shop.example/koopla",
    );
    expect(checkAppURL(undefined)).toBeUndefined();
  });

  it.each(["shop.example/koopla", "ws://shop.example/koopla"])(
    "refuses %s, naming KOOPLA_APP_URL",
    (value) => {
      const error = catchError(() => checkAppURL(value));

      expect(error).toBeInstanceOf(ConfigError);
      expect(error).toMatchObject({ code: "config_invalid", setting: "url" });
      expect((error as Error).message).toContain("KOOPLA_APP_URL");
    },
  );
});

describe("koopla()", () => {
  it("doesn't throw for a missing token: connect does", async () => {
    vi.stubEnv("KOOPLA_TOKEN", "");
    try {
      const app = koopla({ name: "shop", manifest: {} });

      await expect(app.connect()).rejects.toBeInstanceOf(ConfigError);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the environment once, when it is called", async () => {
    vi.stubEnv("KOOPLA_TOKEN", "");
    try {
      const app = koopla({ name: "shop", manifest: {} });
      vi.stubEnv("KOOPLA_TOKEN", "kpl_later");

      await expect(app.connect()).rejects.toMatchObject({ setting: "token" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
