/** Where on a signature canvas a finger or mouse is. The box on screen is often
 *  wider than the drawing inside it, so screen distance has to be scaled. */
export function padPoint(
  clientX: number, clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  pad: { width: number; height: number },
): { x: number; y: number } {
  return {
    x: ((clientX - rect.left) * pad.width) / (rect.width || pad.width),
    y: ((clientY - rect.top) * pad.height) / (rect.height || pad.height),
  };
}
