import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";

const hash=(key)=>createHash("sha256").update(key).digest("hex");
for(const credentials of [false,true]){
test("1.45 migration and rollback "+(credentials?"with tokens and feed":"without credentials"), t=>{
 const cwd=mkdtempSync(join(tmpdir(),"ld-test-"));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,"source.sqlite3");
 const db=new DatabaseSync(source);
 db.exec(readFileSync("tests/fixtures/linkding-1.45.sql","utf8"));
 db.close();
 // Files that live beside db.sqlite3 in a real Linkding data folder.
 for(const dir of ["assets","favicons"]) mkdirSync(join(cwd,dir));
 writeFileSync(join(cwd,"assets/snapshot_7.html.gz"),"seven");
 writeFileSync(join(cwd,"assets/snapshot_8.html.gz"),"eight");
 writeFileSync(join(cwd,"favicons/a.ico"),"icon");
 writeFileSync(join(cwd,"secretkey.txt"),"secret");
 const original=readFileSync(source);
 const run=(...args)=>execFileSync(process.execPath,[resolve("scripts/from-sqlite.js"),source,"fixture",...args],{cwd,stdio:"pipe"});
 run(...(credentials?["--tokens","--feed"]:[]));
 const sql=readFileSync(join(cwd,".local/import.sql"),"utf8");
 assert.ok(!sql.includes("a".repeat(40)));
 assert.throws(()=>run()); // never overwrite a credential-bearing file
 const schema=readdirSync("migrations").sort().map((f)=>readFileSync("migrations/"+f,"utf8")).join("\n");
 const init=schema+"INSERT INTO owner(id,username,salt,verifier,feed_key) VALUES(1,'fixture','s','v','"+"c".repeat(40)+"');\n";
 const d1=new DatabaseSync(":memory:");
 d1.exec(init+sql);
 const one=(query)=>d1.prepare(query).get();
 assert.equal(one("SELECT digest FROM tokens")?.digest,credentials?hash("a".repeat(40)):undefined);
 assert.equal(one("SELECT feed_key FROM owner").feed_key,(credentials?"b":"c").repeat(40));
 assert.equal(one("SELECT date_added FROM bookmarks WHERE id=7").date_added,"2023-02-01T12:00:00.000123Z");
 const p=JSON.parse(one("SELECT profile FROM owner").profile);
 assert.equal(p.items_per_page,150);
 assert.equal(p.enable_public_sharing,true);
 assert.equal(p.enable_automatic_html_snapshots,true);
 assert.equal(p.search_preferences.sort,"title_asc");
 assert.equal(one("SELECT filter_shared FROM bundles").filter_shared,"off");
 assert.equal(one("SELECT website_title FROM bookmark_legacy").website_title,"Old");
 assert.equal(one("SELECT tag FROM bookmark_tags WHERE bookmark=7").tag,3);
 assert.throws(()=>d1.exec(sql),/CHECK constraint/);
 d1.close();

 const changes=`
 UPDATE bookmarks SET title='Edited' WHERE id=7;
 UPDATE bookmarks SET url='https://moved.example/other',normalized='https://moved.example/other' WHERE id=8;
 INSERT INTO assets VALUES(12,7,'2024-01-01T00:00:00.000000Z',3,'snapshot','text/html','Page','complete',X'616263');
 INSERT INTO tokens VALUES(5,'${hash("d".repeat(40))}','Added','2023-01-01T00:00:00.000000Z');`;
 const dump=join(cwd,"d1.sql"), dest=join(cwd,"restore"), keys=join(cwd,"keys");
 writeFileSync(dump,init+sql+changes);
 const restore=(...args)=>execFileSync("python3",[resolve("scripts/to-sqlite.py"),source,dump,dest,...args],{cwd,stdio:"pipe",encoding:"utf8"});
 assert.throws(()=>restore(),/Missing original key/);
 writeFileSync(keys,"d".repeat(40)+"\n");
 restore("--keys",keys);
 assert.throws(()=>restore("--keys",keys),/already exists/);
 const restored=new DatabaseSync(join(dest,"db.sqlite3"),{readOnly:true});
 const b=restored.prepare("select * from bookmarks_bookmark where id=7").get();
 assert.equal(b.title,"Edited");
 assert.equal(b.favicon_file,"a.ico");
 assert.equal(b.date_accessed,"2023-03-01 01:02:03");
 const assets=Object.fromEntries(restored.prepare("SELECT file,id,bookmark_id FROM bookmarks_bookmarkasset").all().map((a)=>[a.file,a]));
 // The original snapshot survives; the one for a bookmark whose URL changed does not.
 assert.deepEqual(Object.keys(assets).sort(),["snapshot_7.html.gz","worker-12.bin"]);
 assert.equal(assets["snapshot_7.html.gz"].id,20);
 assert.notEqual(assets["worker-12.bin"].id,20);
 assert.equal(readFileSync(join(dest,"assets/snapshot_7.html.gz"),"utf8"),"seven");
 assert.ok(!existsSync(join(dest,"assets/snapshot_8.html.gz")));
 assert.equal(readFileSync(join(dest,"assets/worker-12.bin"),"utf8"),"abc");
 assert.equal(b.latest_snapshot_id,assets["worker-12.bin"].id); // newest complete snapshot
 assert.equal(restored.prepare("select latest_snapshot_id l from bookmarks_bookmark where id=8").get().l,null);
 assert.equal(readFileSync(join(dest,"favicons/a.ico"),"utf8"),"icon");
 assert.equal(readFileSync(join(dest,"secretkey.txt"),"utf8"),"secret");
 assert.equal(restored.prepare("SELECT count(*) n FROM bookmarks_apitoken").get().n,credentials?2:1);
 assert.equal(restored.prepare("SELECT count(*) n FROM django_session").get().n,0);
 assert.equal(restored.prepare("SELECT password FROM auth_user").get().password,"original");
 restored.close();
 assert.deepEqual(readFileSync(source),original);
 // A backup copied away from its data folder: warn about what cannot be restored.
 const empty=join(cwd,"empty"); mkdirSync(empty);
 const warned=spawnSync("python3",[resolve("scripts/to-sqlite.py"),source,dump,join(cwd,"restore2"),"--keys",keys,"--data",empty],{cwd,encoding:"utf8"});
 assert.equal(warned.status,0,warned.stderr);
 for(const text of ["file not found: snapshot_7.html.gz","No favicons/","No previews/","No secretkey.txt"])
   assert.ok(warned.stderr.includes(text),text+" in "+warned.stderr);
 const second=new DatabaseSync(join(cwd,"restore2/db.sqlite3"),{readOnly:true});
 assert.equal(second.prepare("SELECT count(*) n FROM bookmarks_bookmarkasset WHERE id=20").get().n,1);
 second.close();
});
}
