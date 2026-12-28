import type { SVGProps } from "react";

export function BnbIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 32 32" fill="none" {...props}>
      <circle cx="16" cy="16" r="15" fill="#F3BA2F" />
      <path
        d="M16 7.5l2.6 2.6-5.2 5.2-2.6-2.6L16 7.5zm0 17l-2.6-2.6 5.2-5.2 2.6 2.6L16 24.5zm-6.1-8.5l2.6-2.6 2.6 2.6-2.6 2.6-2.6-2.6zm12.2 0l-2.6 2.6-2.6-2.6 2.6-2.6 2.6 2.6zM16 13.8l2.2 2.2-2.2 2.2-2.2-2.2 2.2-2.2z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export default BnbIcon;
