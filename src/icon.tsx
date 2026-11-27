// The Claude mark for the agent type: Buzz shows a type's icon in the New agent
// dialog's Harness menu and on library cards, and falls back to a robot for a
// type without one. Built with buzz-app's own `defineIcon`, as its harness
// marks are (src/shared/design-system/icons), so it takes the same size and
// decorative defaults.
import { forwardRef } from "react";
import {
  defineIcon,
  type IconProps,
} from "@buzz/shared/design-system/icons/createDecorativeIcon";

/** The square drawing area, in its own units. */
const TILE_SIZE = 512;
const VIEW_BOX = `0 0 ${TILE_SIZE} ${TILE_SIZE}`;
/** 15% of the tile, as on the tiled harness marks in Buzz (HarnessLogos.tsx). */
const TILE_RADIUS = 77;
/** The mark's tile and glyph: a terracotta tile with a white starburst. */
const TILE = "#D97757";
const GLYPH = "#ffffff";

/** A starburst on a terracotta tile; drawn for this plugin, so no
 * brand asset is copied. Only the tile corners are rounded, so the mark sits
 * in Buzz's rounded type menus as its own marks do. */
const ClaudeLogoArtwork = forwardRef<SVGSVGElement, IconProps>(
  function ClaudeLogoArtwork({ size = "1em", ...props }, ref) {
    return (
      // biome-ignore lint/a11y/noSvgWithoutTitle: Buzz supplies accessibility semantics, as for its own marks.
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox={VIEW_BOX}
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <rect
          width={TILE_SIZE}
          height={TILE_SIZE}
          rx={TILE_RADIUS}
          fill={TILE}
        />
        <path d="M275.0 256.0L256.0 86.0L237.0 256.0ZM271.4 267.2L338.3 142.7L240.6 244.8ZM261.9 274.1L417.7 203.5L250.1 237.9ZM250.1 274.1L389.1 299.3L261.9 237.9ZM240.6 267.2L355.9 393.5L271.4 244.8ZM237.0 256.0L256.0 396.0L275.0 256.0ZM240.6 244.8L156.1 393.5L271.4 267.2ZM250.1 237.9L122.9 299.3L261.9 274.1ZM261.9 237.9L94.3 203.5L250.1 274.1ZM271.4 244.8L173.7 142.7L240.6 267.2Z" fill={GLYPH} />
        <circle cx={256} cy={256} r={30} fill={GLYPH} />
      </svg>
    );
  },
);

export const ClaudeIcon = defineIcon("custom", ClaudeLogoArtwork, {
  meaning: "Claude harness",
  category: "Custom brand mark",
  provenance: "Drawn for this plugin (no brand asset copied)",
  intendedSizes: [{ width: 32, height: 32 }],
});
