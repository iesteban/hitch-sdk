// The asset map is provided by the build (or a test alias), see contract.ts.
declare module "virtual:hitch/assets" {
  import type { AssetMap } from "./contract";

  const assets: AssetMap;
  export default assets;
}
