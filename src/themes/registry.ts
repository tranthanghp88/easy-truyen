import type { ReaderThemeDefinition } from "../types/models";

export const THEMES: Record<string, ReaderThemeDefinition> = {
  light: {
    id: "light",
    name: "Sáng",
    mode: "light",
    tokens: {
      appBg: "#f7f6f2",
      surface: "#ffffff",
      surfaceElevated: "#ffffff",
      textPrimary: "#18201e",
      textSecondary: "#747a76",
      border: "#dedfd9",
      accent: "#d16f56",
      accentHover: "#af5541",
      readerBg: "#f4f2ec",
      readerText: "#202522",
      readerMuted: "#747a76",
      readerSelection: "#e2e8f0",
      headerBg: "#f4f2ec",
      drawerBg: "#fbfaf6",
      cardBg: "#ffffff",
      shadow: "0 10px 30px rgba(0,0,0,0.05)",
      radius: "6px"
    }
  },
  warm: {
    id: "warm",
    name: "Ấm áp",
    mode: "light",
    tokens: {
      appBg: "#fcfaf2",
      surface: "#faf6eb",
      surfaceElevated: "#f4ecd8",
      textPrimary: "#30291f",
      textSecondary: "#776d5d",
      border: "#d3c5ad",
      accent: "#b7654e",
      accentHover: "#9a4836",
      readerBg: "#eee5d3",
      readerText: "#30291f",
      readerMuted: "#776d5d",
      readerSelection: "#e5d5b7",
      headerBg: "#eee5d3",
      drawerBg: "#eee5d3",
      cardBg: "#faf6eb",
      shadow: "0 10px 30px rgba(0,0,0,0.05)",
      radius: "6px"
    }
  },
  dark: {
    id: "dark",
    name: "Tối",
    mode: "dark",
    tokens: {
      appBg: "#121413",
      surface: "#1b1e1c",
      surfaceElevated: "#242826",
      textPrimary: "#d7d5cd",
      textSecondary: "#949b95",
      border: "#373c38",
      accent: "#c77a62",
      accentHover: "#a85d46",
      readerBg: "#1b1e1c",
      readerText: "#d7d5cd",
      readerMuted: "#949b95",
      readerSelection: "#2c3530",
      headerBg: "#1b1e1c",
      drawerBg: "#1b1e1c",
      cardBg: "#1b1e1c",
      shadow: "0 10px 30px rgba(0,0,0,0.2)",
      radius: "6px"
    }
  },
  midnight: {
    id: "midnight",
    name: "Nửa đêm",
    mode: "dark",
    tokens: {
      appBg: "#0b0f19",
      surface: "#0f172a",
      surfaceElevated: "#1e293b",
      textPrimary: "#e2e8f0",
      textSecondary: "#94a3b8",
      border: "#334155",
      accent: "#f43f5e",
      accentHover: "#e11d48",
      readerBg: "#0b0f19",
      readerText: "#e2e8f0",
      readerMuted: "#94a3b8",
      readerSelection: "#1e293b",
      headerBg: "#0b0f19",
      drawerBg: "#0f172a",
      cardBg: "#0f172a",
      shadow: "0 15px 40px rgba(0,0,0,0.3)",
      radius: "8px"
    }
  }
};

export const DEFAULT_THEME = THEMES.light;

export function applyTheme(themeId: string) {
  const allowed = ["light", "warm", "dark", "midnight"];
  const active = allowed.includes(themeId) ? themeId : "light";

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.setAttribute("data-theme", active);
  }
}
