/**
 * Early image-fade marker script. Kept in its own module so the build config
 * can hash the exact same text into the CSP header (runtime hashing in a
 * streamed page happens after Astro has already emitted the header).
 */
export const IMAGE_FADE_SCRIPT = `document.documentElement.classList.add('image-fade-enabled');
const finishImageFade = (event) => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.hasAttribute('data-image-fade')) {
    image.setAttribute('data-image-loaded', '');
  }
};
document.addEventListener('load', finishImageFade, true);
document.addEventListener('error', finishImageFade, true);`;
