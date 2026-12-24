import { execFileSync } from 'node:child_process';
import { readFileSync,writeFileSync } from 'node:fs';
import { env } from 'node:process';
import { PendingSquashEvidence, captureSquashSource, readSquashSource, verifySquashReview } from './merge-queue-source.mjs';
import assert from 'node:assert/strict';
const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const gh=(...args)=>execFileSync('gh',['api',...args],{maxBuffer:2**21});
const graphql=query=>{try{return JSON.parse(gh('graphql','-f','query='+query));}catch(e){const data=JSON.parse(e.stdout);console.log('Unavailable fields',JSON.stringify(data.errors.map(x=>x.path)));throw new Error('test field inaccessible');}};
const api={get:path=>path.startsWith('/graphql?query=')?graphql(decodeURIComponent(path.split('=')[1])):path.endsWith('/zip')?gh(path):JSON.parse(gh(path))};
const rules=()=>api.get('/repos/'+env.GITHUB_REPOSITORY+'/rules/branches/main');
if(env.GITHUB_EVENT_NAME==='workflow_run'){
 const g=api.get('/repos/'+env.GITHUB_REPOSITORY+'/commits/'+event.workflow_run.head_sha);
 if(g.parents.length===2){console.log('MERGE control');process.exit(0);}
 const record=await captureSquashSource({event,env,graphql,rules});
 writeFileSync('queue-source.json',JSON.stringify(record),{flag:'wx'});
 console.log('Recorded',record.binding.number,record.binding.head,record.binding.group);
}else{
 const group=event.merge_group;
 const number=Number(group.head_ref.match(/main\/pr-(\d+)-/)[1]);
 const pr=api.get('/repos/'+env.GITHUB_REPOSITORY+'/pulls/'+number);
 const parents=git('show','-s','--format=%P',group.head_sha).split(' ');
 if(parents.length===2){
   const query='query{repository(owner:"openlup",name:"squash-queue-rehearsal"){databaseId nameWithOwner isPrivate mergeCommitTitle mergeCommitMessage squashMergeCommitTitle squashMergeCommitMessage mergeQueue(branch:"main"){entries(first:20){nodes{state pullRequest{number}}}} pullRequest(number:'+number+'){number state isDraft baseRefName headRefOid headRefName headRepository{databaseId} mergeQueueEntry{id enqueuedAt baseCommit{oid} headCommit{oid tree{oid} messageHeadline parents(first:1){totalCount nodes{oid}} signature{isValid wasSignedByGitHub}}}}}}';
   try{graphql(query);console.log('GraphQL complete');}catch{console.log('Field probe reported');}
   const activeRules=api.get('/repos/'+env.GITHUB_REPOSITORY+'/rules/branches/main').filter(x=>x.type==='merge_queue');
   console.log('Read-only rules',activeRules.map(x=>x.parameters.merge_method));
   assert.deepEqual(parents,[group.base_sha,pr.head.sha]);console.log('MERGE control passed');process.exit(0);}
 assert.deepEqual(parents,[group.base_sha]);
 const tree=git('rev-parse',group.head_sha+'^{tree}');
 const reconstruct=()=>git('merge-tree','--write-tree','--no-messages',group.base_sha,pr.head.sha);
 const observe=()=>readSquashSource({group,prNumber:number,sourceHead:pr.head.sha,sourceRef:pr.head.ref,checkoutTree:tree,graphql,rules});
 git('fetch','--no-tags','--no-write-fetch-head','origin',pr.head.sha);
 if(env.GITHUB_RUN_ATTEMPT==='1'){
   const a=await observe();
   assert.equal(reconstruct(),tree);
   assert.deepEqual(await observe(),a);
   console.log('Live source and reconstructed tree verified',a.number,a.group);
 }
 for(let n=0;;n++){
   try{await verifySquashReview({api,env,group,pr,tree,reconstruct});break;}
   catch(e){if(!(e instanceof PendingSquashEvidence)||n>=4||env.GITHUB_RUN_ATTEMPT!=='1')throw e;await new Promise(r=>setTimeout(r,5000));}
 }
 console.log('Verified proof',env.GITHUB_RUN_ATTEMPT,pr.head.sha,group.head_sha);
}