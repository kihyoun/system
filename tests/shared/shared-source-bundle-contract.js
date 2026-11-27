'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {prepare,push,sourceProof}=require('../e2e/shared-source-bundle');
const vm=require('node:vm');
test('shared source bundle retains exact existing Git commit and native wizard tree',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shared-source-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');fs.mkdirSync(path.join(root,'wizard'));fs.writeFileSync(path.join(root,'wizard/source'),'native source');
  git('add','.');git('commit','-m','Fixture');const parent=git('rev-parse','HEAD');
  fs.writeFileSync(path.join(root,'wizard/source'),'updated native source');git('add','.');git('commit','-m','Update fixture');
  const sha=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}'),wizard=git('rev-parse','HEAD:wizard');
  const expected={sourceLayout:'system-monorepo-v1',sourceRevision:sha,sourceTree:tree,wizardSourceTree:wizard};
  assert.throws(()=>prepare(root,root,{...expected,sourceRevision:'a'.repeat(40)}),/Exact committed/);
  assert.throws(()=>prepare(root,root,{...expected,wizardSourceTree:'b'.repeat(40)}),/Exact committed/);
  const bundle=prepare(root,root,expected),clone=path.join(root,'received');
  execFileSync('git',['clone','--bare',bundle,clone],{stdio:'pipe'});
  assert.equal(execFileSync('git',['--git-dir',clone,'rev-parse',sha+'^{tree}'],{encoding:'utf8'}).trim(),tree);
  assert.equal(execFileSync('git',['--git-dir',clone,'rev-parse',sha+':wizard'],{encoding:'utf8'}).trim(),wizard);
  assert.equal(fs.statSync(bundle).mode&0o777,0o600);assert.throws(()=>prepare(root,root,expected),/already exists/);
  const published=path.join(root,'published');execFileSync('git',['init','--bare',published],{stdio:'pipe'});
  execFileSync('git',['--git-dir',clone,'fsck','--full'],{stdio:'pipe'});
  execFileSync('git',['--git-dir',clone,'push',published,'HEAD:refs/heads/source'],{stdio:'pipe'});
  execFileSync('git',['--git-dir',published,'fsck','--full'],{stdio:'pipe'});
  assert.equal(execFileSync('git',['--git-dir',published,'rev-parse','refs/heads/source'],{encoding:'utf8'}).trim(),sha);
  assert.equal(execFileSync('git',['--git-dir',published,'rev-parse',sha+'^'],{encoding:'utf8'}).trim(),parent);
  assert.equal(execFileSync('git',['--git-dir',published,'rev-parse',sha+'^{tree}'],{encoding:'utf8'}).trim(),tree);
  assert.equal(execFileSync('git',['--git-dir',published,'rev-parse',sha+':wizard'],{encoding:'utf8'}).trim(),wizard);
});
test('shared source preparation rejects shallow history before writing a bundle',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shared-source-shallow-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),checkout=path.join(root,'shallow');
  execFileSync('git',['init',source],{stdio:'pipe'});
  const git=(...args)=>execFileSync('git',['-C',source,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');fs.mkdirSync(path.join(source,'wizard'));
  for(let n=0;n<2;n++){fs.writeFileSync(path.join(source,'wizard/source'),String(n));git('add','.');git('commit','-m','Fixture '+n);}
  const sha=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}'),wizard=git('rev-parse','HEAD:wizard');
  execFileSync('git',['clone','--depth','1','file://'+source,checkout],{stdio:'pipe'});
  assert.equal(execFileSync('git',['-C',checkout,'rev-parse','--is-shallow-repository'],{encoding:'utf8'}).trim(),'true');
  assert.throws(()=>prepare(checkout,root,{sourceLayout:'system-monorepo-v1',sourceRevision:sha,sourceTree:tree,wizardSourceTree:wizard}),/Complete non-shallow shared System source required/);
  assert.equal(fs.existsSync(path.join(root,'shared-source.bundle')),false);
});

test('serialized v2 receive verifies the exact nested tree before pushing its committed source', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shared-source-nested-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const checkout=path.join(root,'checkout'),published=path.join(root,'published');
  const git=(...args)=>execFileSync('git',['-C',checkout,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  fs.mkdirSync(path.join(checkout,'apps/wizard'),{recursive:true});
  git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  fs.writeFileSync(path.join(checkout,'apps/wizard/source'),'committed nested Wizard');
  git('add','.');git('commit','-m','Fixture');
  const expected={
    sourceLayout:'system-monorepo-v2',
    sourceRevision:git('rev-parse','HEAD'),
    sourceTree:git('rev-parse','HEAD^{tree}'),
    wizardSourceTree:git('rev-parse','HEAD:apps/wizard'),
  };
  assert.throws(()=>prepare(checkout,root,{...expected,sourceLayout:'system-monorepo-v1'}),/Exact committed/);
  assert.throws(()=>prepare(checkout,root,{...expected,sourceLayout:'unknown'}),/Exact committed/);
  const bundle=prepare(checkout,root,expected);
  execFileSync('git',['init','--bare',published],{stdio:'pipe'});
  execFileSync('git',['--git-dir',published,'config','receive.advertisePushOptions','true']);
  const read=branch=>execFileSync('git',['--git-dir',published,'rev-parse','--verify','refs/heads/'+branch],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const receive=vm.runInNewContext('('+push.toString()+')',{require,process,Buffer});
  const transport=(branch,proof)=>{
    const temporary=path.join(root,branch);
    fs.copyFileSync(bundle,temporary+'.bundle');
    return receive(JSON.parse(JSON.stringify({temporary,...proof,url:published,branch,token:'unused-local-fixture'})));
  };
  const spoofed=sourceProof({...expected,sourceLayout:'system-monorepo-v1'});
  assert.throws(()=>transport('wrong-layout',spoofed),/shared-source-identity-changed/);
  assert.throws(()=>read('wrong-layout'));
  transport('verified',sourceProof(expected));
  assert.equal(read('verified'),expected.sourceRevision);

  fs.cpSync(path.join(checkout,'apps/wizard'),path.join(checkout,'wizard'),{recursive:true});
  git('add','.');git('commit','-m','Ambiguous roots');
  const current=()=>({...expected,sourceRevision:git('rev-parse','HEAD'),sourceTree:git('rev-parse','HEAD^{tree}')});
  assert.throws(()=>prepare(checkout,root,current()),/Exact committed/);
  fs.rmSync(path.join(checkout,'wizard'),{recursive:true});
  fs.rmSync(path.join(checkout,'apps/wizard'),{recursive:true});
  fs.symlinkSync('../missing',path.join(checkout,'apps/wizard'));
  git('add','.');git('commit','-m','Symlink root');
  assert.throws(()=>prepare(checkout,root,current()),/Exact committed/);
});
