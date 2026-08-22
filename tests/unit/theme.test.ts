import test from "node:test";
import assert from "node:assert/strict";
import { THEMES, applyTheme, DEFAULT_THEME } from "../../src/themes/registry.ts";

const attributeMap = new Map<string, string>();
const styleMap = new Map<string, string>();

const mockDocument = {
  documentElement: {
    setAttribute: (name: string, value: string) => {
      attributeMap.set(name, value);
    },
    style: {
      setProperty: (name: string, value: string) => {
        styleMap.set(name, value);
      }
    }
  }
};

Object.defineProperty(global, "document", {
  value: mockDocument,
  writable: true
});

test("Theme Registry - basic structure and default themes", () => {
  assert.ok(THEMES.light);
  assert.ok(THEMES.warm);
  assert.ok(THEMES.dark);
  assert.ok(THEMES.midnight);

  assert.equal(THEMES.light.id, "light");
  assert.equal(THEMES.light.mode, "light");
  assert.equal(THEMES.midnight.mode, "dark");
});

test("Theme Registry - applyTheme sets html attribute", () => {
  attributeMap.clear();

  applyTheme("midnight");

  // Check html data-theme attribute
  assert.equal(attributeMap.get("data-theme"), "midnight");
});

test("Theme Registry - applyTheme fallback for invalid theme", () => {
  attributeMap.clear();

  applyTheme("invalid-neon-theme");

  // Should fallback to default (light)
  assert.equal(attributeMap.get("data-theme"), DEFAULT_THEME.id);
});
