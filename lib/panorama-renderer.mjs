import { readFileSync } from 'node:fs';

// Pannellum 2.5.7 evicts invisible faces from the draw list and its Image
// loader cannot be cancelled. Keep its projection, LOD and shaders, exposing
// only the sorted draw list and texture upload to the active viewer.
// Use the pinned, licensed source, never mutate node_modules or global Image.
export function panoramaRenderer() {
  const read = name => readFileSync(new URL('../node_modules/pannellum/src/js/'+name+'.js', import.meta.url),'utf8');
  let renderer = read('libpannellum');
  function adapt(anchor, replacement) {
    if (renderer.split(anchor).length !== 2) throw Error('请检查 Pannellum 版本与全景渲染适配器');
    renderer = renderer.replace(anchor, replacement);
  }
  adapt('if (checkSquareInView(rotPersp, node.vertices)) {',
    'if (node.level === 1 || checkSquareInView(rotPersp, node.vertices)) {');
  adapt('if (pendingTextureRequests.length === 0) {', `if (this.scheduleTiles) {
                this.scheduleTiles(program.currentNodes, function(node, bitmap) {
                    node.texture = gl.createTexture();
                    if (!node.texture) throw Error('全景纹理分配失败');
                    processLoadedTexture(bitmap, node.texture);
                    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) {
                        gl.deleteTexture(node.texture);
                        throw Error('全景纹理载入失败');
                    }
                    node.textureLoaded = 2;
                });
            } else if (pendingTextureRequests.length === 0) {`);
  // The first render can run synchronously, before the viewer is returned.
  renderer += '\n' + read('pannellum');
  // Reuse already displayed, protected pixels for the interactive fallback.
  // Avoid a second network fetch and Pannellum's uncancellable image XHR.
  const multi="} else if (config.type == 'multires') {\n        onImageLoad();";
  adapt(multi, ` } else if (initialConfig.posterFrame) {
        panoImage = initialConfig.posterFrame;
        // The viewer assigns its public methods after calling init().
        queueMicrotask(function() {
            if (destroyed) return;
            try { onImageLoad(); } catch (_) { fireEvent('error'); }
        });
    `+multi);
  const init='renderer = new libpannellum.renderer(renderContainer);';
  adapt(init, init+'\n    renderer.scheduleTiles = initialConfig.scheduleTiles;');
  return renderer;
}
