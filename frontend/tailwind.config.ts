import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./hooks/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        border: "hsl(32 18% 84%)",
        input: "hsl(34 28% 96%)",
        ring: "hsl(18 54% 38%)",
        background: "hsl(36 42% 96%)",
        foreground: "hsl(20 22% 16%)",
        primary: {
          DEFAULT: "hsl(18 54% 38%)",
          foreground: "hsl(36 42% 98%)",
        },
        secondary: {
          DEFAULT: "hsl(37 27% 90%)",
          foreground: "hsl(22 18% 22%)",
        },
        muted: {
          DEFAULT: "hsl(34 30% 92%)",
          foreground: "hsl(24 10% 42%)",
        },
        accent: {
          DEFAULT: "hsl(42 50% 86%)",
          foreground: "hsl(20 22% 18%)",
        },
        destructive: {
          DEFAULT: "hsl(0 72% 50%)",
          foreground: "hsl(0 0% 98%)",
        },
        card: {
          DEFAULT: "hsl(40 36% 98%)",
          foreground: "hsl(20 22% 16%)",
        },
      },
      boxShadow: {
        panel: "0 10px 30px rgba(95, 66, 42, 0.08)",
      },
      borderRadius: {
        xl: "1.25rem",
      },
    },
  },
  plugins: [],
};

export default config;
