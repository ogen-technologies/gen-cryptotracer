import { fileURLToPath } from 'node:url';

const frameworkStyles = fileURLToPath(
  new URL('./', import.meta.resolve('@ogen-technologies/gen-vue/assets/styles/index.css')),
);
const alternatePalette = /\[data-(?:appearance=["']?[123]["']?|theme=["']?light["']?)\]/;

// gen-vue publishes one stylesheet for all palettes. Both clients ship the Accueil palette.
export default {
  plugins: [
    {
      postcssPlugin: 'cryptotracer-accueil',
      Rule(rule) {
        if (!rule.source?.input.file?.startsWith(frameworkStyles)) return;
        const selectors = rule.selectors.filter((selector) => !alternatePalette.test(selector));
        if (!selectors.length) rule.remove();
        else if (selectors.length !== rule.selectors.length) rule.selectors = selectors;
      },
    },
  ],
};
