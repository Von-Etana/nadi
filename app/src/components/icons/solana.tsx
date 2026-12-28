import type { SVGProps } from "react";

export function SolanaIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 32 32" fill="none" {...props}>
      <defs>
        <linearGradient id="sol-bg" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#9945FF" />
          <stop offset="50%" stopColor="#5D7BFF" />
          <stop offset="100%" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="#12141D" />
      <path
        d="M10.1 20.1c.2-.2.4-.3.7-.3h12.8c.4 0 .6.5.3.8l-2 2c-.2.2-.4.3-.7.3H8.4c-.4 0-.6-.5-.3-.8l2-2z"
        fill="url(#sol-bg)"
      />
      <path
        d="M10.1 9.4c.2-.2.4-.3.7-.3h12.8c.4 0 .6.5.3.8l-2 2c-.2.2-.4.3-.7.3H8.4c-.4 0-.6-.5-.3-.8l2-2z"
        fill="url(#sol-bg)"
      />
      <path
        d="M21.9 14.7c-.2-.2-.4-.3-.7-.3H8.4c-.4 0-.6.5-.3.8l2 2c.2.2.4.3.7.3h12.8c.4 0 .6-.5.3-.8l-2-2z"
        fill="url(#sol-bg)"
      />
    </svg>
  );
}

export default SolanaIcon;
