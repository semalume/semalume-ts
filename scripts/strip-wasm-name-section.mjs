import fs from 'node:fs';
function u32(b, o) { let v=0,s=0; for (;;) { const x=b[o.i++]; v|=(x&0x7f)<<s; if(!(x&0x80)) return v; s+=7; } }
for (const file of process.argv.slice(2)) {
  const b = fs.readFileSync(file); const chunks=[b.subarray(0,8)]; const o={i:8};
  while (o.i < b.length) {
    const start=o.i; const id=b[o.i++]; const size=u32(b,o); const end=o.i+size;
    if (id === 0) { const nameLen=u32(b,o); const name=b.subarray(o.i,o.i+nameLen).toString('utf8'); if (name === 'name') { o.i=end; continue; } }
    chunks.push(b.subarray(start,end)); o.i=end;
  }
  fs.writeFileSync(file, Buffer.concat(chunks));
}
