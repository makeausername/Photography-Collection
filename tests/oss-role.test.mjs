import test from 'node:test';
import assert from 'node:assert/strict';
import { storageConfig,roleClients } from '../lib/storage.mjs';

const env={STORAGE_PROVIDER:'oss',OSS_ECS_ROLE:'Portfolio',OSS_BUCKET:'portfolio-test',OSS_REGION:'oss-cn-hangzhou',OSS_PUBLIC_BASE_URL:'https://img.example.com'};
test('ECS 角色只接受单一凭据来源和合法角色名',()=>{
  assert.equal(storageConfig(env).role,'Portfolio');
  for(const patch of [{OSS_ECS_ROLE:'../other'},{OSS_ECS_ROLE:''},{OSS_ACCESS_KEY_ID:'x'},{OSS_STS_TOKEN:'x'}])assert.throws(()=>storageConfig({...env,...patch}));
});
test('IMDSv2 并发刷新、签名和内网读写共用同一代凭证，异常可恢复',async()=>{
  let now=0,calls=0,fail=false;
  const request=async(url,opts)=>{
    assert.equal(opts.redirect,'error');
    if(opts.method==='PUT'){calls++;return new Response('mock-token');}
    assert.equal(opts.headers['X-aliyun-ecs-metadata-token'],'mock-token');
    assert.ok(url.endsWith('/security-credentials/Portfolio'));
    return Response.json({Code:'Success',AccessKeyId:String(calls),AccessKeySecret:'test',SecurityToken:'test',Expiration:new Date(now+(fail?30000:3600000)).toISOString()});
  };
  const {client,signer}=roleClients(storageConfig(env),c=>({client:{get:()=>c.accessKeyId},signer:{signatureUrlV4:()=>c.accessKeyId}}),request,()=>now);
  assert.deepEqual(await Promise.all([client.get(),signer.signatureUrlV4()]),['1','1']);
  assert.equal(await client.get(),'1');
  now+=301000;
  assert.equal(await signer.signatureUrlV4(),'2');
  now+=301000;fail=true;
  await assert.rejects(client.get(),/有效期不足/);
  fail=false;
  assert.equal(await signer.signatureUrlV4(),'4');
});
