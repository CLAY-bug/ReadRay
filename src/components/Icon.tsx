const paths = {
  scan: "M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M7 9h10M7 13h10M7 17h6",
  paste: "M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h6",
  copy: "M9 9h11v12H9zM5 15H3V3h11v2",
  sound: "M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  stop: "M6 6h12v12H6z",
  arrow: "M6 18 18 6M7 6h11v11",
  back: "M20 12H4m7 7-7-7 7-7",
  forward: "M4 12h16m-7-7 7 7-7 7",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  eyeOff: "M3 3l18 18M9.6 5.3Q10.8 5 12 5c6.4 0 10 7 10 7s-.8 1.6-2.4 3.3M6 6.9A17 17 0 0 0 2 12s3.6 7 10 7q2.7 0 5-1.3M10 10a3 3 0 0 0 4 4",
  down: "m6 9 6 6 6-6",
  keyboard: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 4h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M6 12.5h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M8 16h8",
  key: "M14 14a6 6 0 1 0-4-4L3 17v4h4v-3h3v-2zm2-7h.01",
  edit: "m14 6 4 4M4 20l4.6-1L20 7.6a2.8 2.8 0 0 0-4-4L4.8 15Z",
  trash: "M3.5 6h17M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  shield: "M12 2.5c2 1.6 5.6 2.8 8 3v5.2c0 5.2-3 8.5-8 11-5-2.5-8-5.8-8-11V5.5c2.4-.2 6-1.4 8-3Zm-3.4 9.3 2.4 2.4 4.7-4.8",
  settings: "M9.7 3.4 10.3 2h3.4l.6 1.4.4 1.4 1.6.9 2.8-.6 1.8 3-1.9 2.1v3.6l1.9 2.1-1.8 3-2.8-.6-1.6.9-.4 1.4-.6 1.4h-3.4l-.6-1.4-.4-1.4-1.6-.9-2.8.6-1.8-3L5 13.8v-3.6L3.1 8.1l1.8-3 2.8.6 1.6-.9zM15.3 12a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 1 1 6.6 0Z",
  power: "M12 2.5v9M6.5 5.7a8.5 8.5 0 1 0 11 0",
  check: "m4 12 5 5L20 6",
  minus: "M4 12h16",
  close: "M5 5l14 14M19 5 5 19",
  pin: "M7 3h10l-1 6 3 3v1.5H5V12l3-3zM12 14v7",
  translate: "M2 5h13M8.5 2v3M12 5c-1 5-4 9-9.5 12M5 9c1 2 3 4 5.5 5.5M12 21l5-12 5 12m-8.5-4h7",
  link: "m9 15 6-6m-4 7-2.5 2.5a4 4 0 0 1-5.6-5.6L7 9a4 4 0 0 1 5.5 0M13 8l2.5-2.5a4 4 0 1 1 5.6 5.6L17 15a4 4 0 0 1-5.5 0",
  compare: "M3 8h17l-4-4m5 12H4l4 4",
  quote: "M4 14c0-4 2-6.5 6-8M4 14v4h6v-6H4m10 2c0-4 2-6.5 6-8m-6 8v4h6v-6h-6",
  diagram: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  lines: "M3 5h18M3 12h18M3 19h11",
  alert: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM12 7.5v5.2m0 3.5v.2",
  retry: "M4 4v6h6m-6 0a8 8 0 1 1 .8 6",
};

export type IconName = keyof typeof paths;

export default function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} aria-hidden="true" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
