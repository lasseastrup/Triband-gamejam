declare module 'virtual:packed-assets' {
  /**
   * The public files an artifact does not serve, by their path under public/ ('models/bear.glb'), as base64. Made by
   * the artifact build (tools/artifact/packAssets.mjs); the module does not exist in any other build.
   */
  const packed: Record<string, string>;
  export default packed;
}
