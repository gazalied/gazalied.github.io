// Layout units are initially 100 projected metres. At close scales, the
// same lane pitch becomes a screen-space pitch through the camera scale.
export const arteriStyle=Object.freeze({
  id:'arteri-default',
  pitch:.195,
  inkRatio:.76,
  outerClearance:.15,
  corridorClearance:.12,
  turnRadiusInPitches:2.65,
  portMarginInPitches:1.4,
  minimumLanePixels:2.55,
  maximumLanePixels:9.5,
  overviewStroke:2,
  areaThreshold:22,
  localityRatio:6.4,
});
export const bundleEnvelope=lanes=>arteriStyle.pitch*(Math.max(1,lanes)-1+arteriStyle.inkRatio)+2*arteriStyle.outerClearance;

export function strokeStyle(scale,overview,grouped=false) {
  const {pitch,minimumLanePixels,maximumLanePixels,inkRatio,overviewStroke}=arteriStyle;
  const gap=Math.min(maximumLanePixels,Math.max(minimumLanePixels,scale*pitch));
  return {gap,stroke:overview?overviewStroke:grouped?Math.max(2.4,gap*inkRatio):gap*inkRatio,
    separator:Math.min(1.65,gap*(1-inkRatio)*.88)};
}
