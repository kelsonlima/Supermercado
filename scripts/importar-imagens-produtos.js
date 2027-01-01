/**
 * Baixa imagens de um manifesto de URLs diretas autorizadas e atualiza uma cópia
 * do CSV do catálogo. Não faz scraping nem contorna proteções de sites.
 * Uso: node scripts/importar-imagens-produtos.js caminho/manifesto-imagens.csv
 * Manifesto: sku;imagem_url  (ou nome;imagem_url)
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'importacao', 'produtos-10mil-prontos-para-importar.csv');
const OUT_DIR = path.join(ROOT, 'public', 'images', 'produtos');
const OUT_CSV = path.join(ROOT, 'importacao', 'produtos-com-imagens.csv');
const ALLOWED = new Set(['Mercearia', 'Bebidas', 'Limpeza', 'Higiene e beleza', 'Carnes e peixes', 'Biscoitos e chocolates']);
const MAX_BYTES = 8 * 1024 * 1024;

function parse(text) {
  const rows=[]; let row=[], cell='', quoted=false;
  for(let i=0;i<text.length;i++) { const c=text[i], n=text[i+1];
    if(c==='"' && quoted && n==='"'){cell+='"';i++;}
    else if(c==='"') quoted=!quoted;
    else if(c===';'&&!quoted){row.push(cell);cell='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&n==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  row.push(cell); if(row.some(x=>x.trim()))rows.push(row); return rows;
}
function csvCell(v){const s=String(v??'');return /[;"\r\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}
function slug(s){return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,70)||'produto';}
async function main(){
  const manifestPath=process.argv[2]; if(!manifestPath){console.error('Informe o manifesto CSV: sku;imagem_url ou nome;imagem_url');process.exit(1);}
  const catalog=parse((await fs.readFile(SOURCE,'utf8')).replace(/^\uFEFF/,''));
  const headers=catalog.shift(); const idx=Object.fromEntries(headers.map((h,i)=>[h.trim(),i]));
  const mapRows=parse((await fs.readFile(path.resolve(manifestPath),'utf8')).replace(/^\uFEFF/,''));
  const mh=mapRows.shift().map(x=>x.trim().toLowerCase());
  const keyCol=mh.indexOf('sku')>=0?'sku':'nome'; const keyIdx=mh.indexOf(keyCol); const urlIdx=mh.indexOf('imagem_url')>=0?mh.indexOf('imagem_url'):mh.indexOf('url');
  if(keyIdx<0||urlIdx<0) throw new Error('Cabeçalho obrigatório: sku;imagem_url (ou nome;imagem_url).');
  const urls=new Map(mapRows.map(r=>[String(r[keyIdx]||'').trim(),String(r[urlIdx]||'').trim()]).filter(x=>x[0]&&x[1]));
  await fs.mkdir(OUT_DIR,{recursive:true}); let downloaded=0, skipped=0, failed=0;
  for(const r of catalog){
    const category=r[idx.categoria]; if(!ALLOWED.has(category)){skipped++;continue;}
    const key=r[idx[keyCol==='sku'?'sku':'nome']]; const url=urls.get(String(key||'').trim()); if(!url)continue;
    let parsed; try{parsed=new URL(url);}catch{failed++;continue;}
    if(parsed.protocol!=='https:'){console.warn('Ignorada URL não HTTPS:',key);failed++;continue;}
    try{
      const res=await fetch(parsed,{redirect:'follow',signal:AbortSignal.timeout(20000),headers:{'User-Agent':'Paleta-Image-Importer/1.0'}});
      if(!res.ok)throw new Error(`HTTP ${res.status}`);
      const type=(res.headers.get('content-type')||'').split(';')[0].toLowerCase();
      const ext=({ 'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/avif':'.avif' })[type]; if(!ext)throw new Error(`Tipo não suportado: ${type||'desconhecido'}`);
      const bytes=Buffer.from(await res.arrayBuffer()); if(bytes.length>MAX_BYTES)throw new Error('Imagem maior que 8 MB');
      const filename=`${slug(key)}-${String(r[idx.id]||downloaded+1)}${ext}`;
      await fs.writeFile(path.join(OUT_DIR,filename),bytes);
      r[idx.imagem_url]=`/images/produtos/${filename}`; downloaded++;
    }catch(e){console.warn(`Falha em ${key}: ${e.message}`);failed++;}
  }
  const output=[headers,...catalog].map(row=>row.map(csvCell).join(';')).join('\n');
  await fs.writeFile(OUT_CSV,'\uFEFF'+output,'utf8');
  console.log(`Concluído. Imagens baixadas: ${downloaded}; fora das categorias: ${skipped}; falhas: ${failed}.`);
  console.log(`CSV atualizado: ${OUT_CSV}`); console.log(`Imagens: ${OUT_DIR}`);
}
main().catch(e=>{console.error(e.message);process.exit(1);});
