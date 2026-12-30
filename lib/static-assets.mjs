import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { panoramaRenderer } from './panorama-renderer.mjs';

export async function mountAssets(app,root) {
  const versions = new Map();
  function asset(url, bytes, versioned=true) {
    const content = Buffer.from(bytes);
    const version = createHash('sha256').update(content).digest('hex').slice(0,20);
    if (versioned) versions.set(url,version);
    const compressed = gzipSync(content);
    app.get(url, (req,res) => {
      const immutable = versioned && req.query.v === version;
      res.set('Cache-Control',immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      res.vary('Accept-Encoding').type(path.extname(url));
      if (req.acceptsEncodings('gzip','identity') === 'gzip') {
        return res.set('Content-Encoding','gzip').send(compressed);
      }
      res.send(content);
    });
  }
  // Keep the two viewers lazy and their existing fallback URLs intact.
  const entries = ['public/gallery.js','public/admin.js','lib/sphere-client.js'];
  const result = await build({absWorkingDir:root, entryPoints:entries, outdir:'assets',
    bundle:true, format:'esm', external:['/vendor/*'], minify:true, write:false,
    target:'es2022', legalComments:'inline'});
  const scripts = new Map(result.outputFiles.map(file=>[path.basename(file.path),file.contents]));
  for (const name of ['gallery.js','admin.js']) asset('/'+name,scripts.get(name));
  const notices = ['@photo-sphere-viewer/core','@photo-sphere-viewer/gyroscope-plugin','three']
    .map(name=>readFileSync(path.join(root,'node_modules',name,'LICENSE'),'utf8')).join('\n');
  asset('/vendor/sphere.js',Buffer.concat([Buffer.from('/*!\n'+notices+'\n*/\n'),scripts.get('sphere-client.js')]),false);
  asset('/vendor/pannellum/portfolio.js',panoramaRenderer(),false);
  asset('/vendor/sphere.css',readFileSync(path.join(root,'node_modules/@photo-sphere-viewer/core/index.css')));
  asset('/vendor/pannellum/pannellum.css',readFileSync(path.join(root,'node_modules/pannellum/build/pannellum.css')));
  for (const name of ['style','portfolio','admin','admin-library','admin-workflow','admin-monitor']) {
    asset('/'+name+'.css', readFileSync(path.join(root,'public',name+'.css')));
  }
  // Replace only trusted template links, before interpolating portfolio data.
  function template(file) {
    return readFileSync(path.join(root,file),'utf8').replace(/(src|href)="([^"]+)"/g,
      (attr,key,url)=>versions.has(url) ? `${key}="${url}?v=${versions.get(url)}"` : attr);
  }
  const admin = template('public/admin.html');
  app.get(['/admin','/admin.html'], (req,res)=>res.set('Cache-Control','no-cache').type('html').send(admin));
  return template('views/layout.html');
}
