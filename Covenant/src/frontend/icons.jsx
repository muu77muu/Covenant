import React from 'react';
import { Icon } from '@forge/react';

// The two warning symbols Covenant uses everywhere (board, issue panel and, drawn in SVG, the map):
//   critical: red circle with a white exclamation mark
//   at risk:  orange triangle with a dark exclamation mark
// Shape tells them apart as well as colour, so they also read in greyscale and for colour-blind
// people. Shown next to a text label, they are decorative (empty label); on their own they need one.
// The glyphs are two-colour: primaryColor fills the shape, secondaryColor the exclamation mark.

export const CriticalIcon = ({ label = '' }) => (
  <Icon glyph="error" size="small" label={label} primaryColor="color.icon.danger" secondaryColor="color.icon.inverse" />
);

export const AtRiskIcon = ({ label = '' }) => (
  <Icon glyph="warning" size="small" label={label} primaryColor="color.icon.accent.orange" secondaryColor="color.icon.warning.inverse" />
);
