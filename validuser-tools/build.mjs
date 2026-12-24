import fs from 'node:fs';
const source=fs.readFileSync('plugins/valid-user/js/index.ts','utf8');
const body=source.replace(/^import .*$/gm,'').replace('export default plugin({','exports.default = plugin({');
const output='(function(exports){Object.defineProperty(exports,Symbol.toStringTag,{value:"Module"});const lazy=get=>new Proxy({}, {get:(_,k)=>{const target=get();const v=target[k];return typeof v==="function"?v.bind(target):v}});const Dispatcher=lazy(()=>valenced.discord.common.flux.Dispatcher),Stores=new Proxy({}, {get:(_,key)=>valenced.discord.flux.Stores[key]}),lookupModule=(...a)=>valenced.modules.finders.lookupModule(...a),withProps=(...a)=>valenced.modules.finders.filters.withProps(...a),getModules=(...a)=>valenced.modules.finders.getModules(...a),withName=(...a)=>valenced.modules.finders.filters.withName(...a),instead=(...a)=>valenced.patcher.instead(...a);\n'+body+'\nreturn exports})({});\n';
fs.mkdirSync('validuser-dist',{recursive:true});
fs.writeFileSync('validuser-dist/index.js',output);
fs.copyFileSync('plugins/valid-user/manifest.json','validuser-dist/manifest.json');
