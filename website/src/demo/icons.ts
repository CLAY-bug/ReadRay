export const appIcons = [
  { id: "paper", name: "纸鳐", src: "./icon.png" },
  {
    id: "blue",
    name: "蓝印",
    src: new URL("../../../public/branding/paper-ray-blue.png", import.meta.url).href,
  },
  {
    id: "vermilion",
    name: "朱笺",
    src: new URL("../../../public/branding/paper-ray-vermilion.png", import.meta.url).href,
  },
  {
    id: "moon",
    name: "捧月",
    src: new URL("../../../public/branding/paper-ray-moon.png", import.meta.url).href,
  },
  {
    id: "reader",
    name: "小书迷",
    src: new URL("../../../public/branding/paper-ray-reader.png", import.meta.url).href,
  },
] as const;

export type AppIcon = (typeof appIcons)[number];
