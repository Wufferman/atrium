/** Small line icons for the sidebar (24-unit grid, drawn with currentColor). No icon library needed for a dozen. */
const paths: Record<string, string> = {
  home: "M4 11.5 12 5l8 6.5V20h-5v-5h-6v5H4z",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2.2 2.2 0 0 0 4 0",
  status: "M3 12h4l2.5-6 5 12 2.5-6h4",
  search: "M10.5 17a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13zM15.5 15.5 20 20",
  systems: "M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01",
  people:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c1.8.8 3 2.9 3 5.5",
  key: "M14.5 9.5a4.5 4.5 0 1 1-1.3-3.2 4.5 4.5 0 0 1 1.3 3.2zM13.2 12.7 20 19.5M17 16.5l2-2",
  events: "M13 3 5 13.5h6L10 21l8-10.5h-6z",
  automations: "M5 6h5v5H5zM14 13h5v5h-5zM10 8.5h2.5a2 2 0 0 1 2 2V13",
  audit: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2",
  branding:
    "M12 21a9 9 0 1 1 9-9c0 2-1.5 3-3 3h-2a2 2 0 0 0-1.5 3.3c.5.6.4 2.7-2.5 2.7zM7.5 11h.01M10 7.5h.01M14.5 7.5h.01",
  account: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7",
  signout: "M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10",
  split: "M4 5h16v14H4zM12 5v14",
  open: "M5 12h14M13 6l6 6-6 6",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  reload: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  check: "M5 12.5l4.5 4.5L19 7",
  alert: "M12 3.5 2.5 20h19zM12 10v4.5M12 17.5h.01",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  collapse: "M15 6l-6 6 6 6",
  expand: "M9 6l6 6-6 6",
};

export type IconName = keyof typeof paths;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={paths[name]} />
    </svg>
  );
}
