# Rebuilds specdata/*.json and testdata/stripe_schema.json from the providers'
# published API descriptions (the "source" of each file). Only operation and
# parameter names are kept. Run from the repository root with the directory the
# descriptions were downloaded to: python3 -I internal/mocks/specdata/gen.py DIR
import json,re,sys
M=sys.argv[1]; out='internal/mocks/specdata/'
d=json.load(open(M+'/spec.json')); S=d['components']['schemas']
ops=[];params={}
PRE=('/v1/payment_intents','/v1/customers','/v1/refunds','/v1/checkout/sessions','/v1/subscriptions','/v1/products','/v1/prices','/v1/invoices','/v1/invoiceitems','/v1/payment_methods','/v1/setup_intents','/v1/coupons','/v1/promotion_codes','/v1/billing_portal/sessions','/v1/events','/v1/disputes','/v1/charges')
for p,v in d['paths'].items():
    for m in ('get','post','delete'):
        if m not in v: continue
        op=m.upper()+' '+p; ops.append(op)
        if p.startswith(PRE) and p.count('/')<=4:
            r=[x['name'] for x in v[m].get('parameters',[]) if x['in']=='query']
            for c in v[m].get('requestBody',{}).get('content',{}).values(): r+=list(c['schema'].get('properties',{}))
            if r: params[op]=sorted(set(r)-{'expand'})
json.dump({'source':'https://github.com/stripe/openapi','version':d['info']['version'],'operations':sorted(ops),'params':params},open(out+'stripe.json','w'),separators=(',',':'))
def prop(s,depth=0):
    r={}
    if s.get('nullable'): r['null']=1
    if 'enum' in s: r['enum']=s['enum']
    if 'type' in s: r['type']=s['type']
    if 'anyOf' in s or '$ref' in s:
        refs=[x['$ref'].split('/')[-1] for x in s.get('anyOf',[s]) if '$ref' in x]; r['ref']=refs; r['str']=int(any(x.get('type')=='string' for x in s.get('anyOf',[])))
        if len(refs)==1 and refs[0] not in TOP and depth<3:
            t=S[refs[0]]; r['obj']=obj(t,depth+1)
    if s.get('type')=='object' and 'properties' in s and depth<3: r['obj']=obj(s,depth+1)
    if s.get('type')=='array' and depth<3: r['items']=prop(s['items'],depth+1)
    return r
def obj(s,depth=0): return {'required':s.get('required',[]),'props':{k:prop(v,depth) for k,v in s.get('properties',{}).items()}}
TOP=['payment_intent','charge','customer','refund','checkout.session','subscription','subscription_item','invoice','dispute','event','product','price','payment_method','line_item','item','invoice_payment','setup_intent','coupon','discount','promotion_code','invoiceitem','billing_portal.session','billing_portal.configuration']
json.dump({t:obj(S[t]) for t in TOP if t in S},open('internal/mocks/testdata/stripe_schema.json','w'),separators=(',',':'))
for f,n in (('pporders.json','paypal_orders'),('pppay.json','paypal_payments')):
    pass
pp=[];ver=[]
for f in ('pporders.json','pppay.json'):
    q=json.load(open(M+'/'+f)); ver.append(q['info']['title']+' '+q['info']['version'])
    for p,v in q['paths'].items():
        for m in v:
            if m in('get','post','patch','delete','put'): pp.append(m.upper()+' '+p)
json.dump({'source':'https://github.com/paypal/paypal-rest-api-specifications','version':', '.join(ver),'operations':sorted(pp)},open(out+'paypal.json','w'),separators=(',',':'))
tw=[];cur=None
for l in open(M+'/twilio.yaml'):
    m=re.match(r'  (/2010\S+):$',l)
    if m: cur=m.group(1)
    m=re.match(r'    (get|post|delete):',l)
    if m and cur: tw.append(m.group(1).upper()+' '+cur)
    if l.startswith('components:'): cur=None
json.dump({'source':'https://github.com/twilio/twilio-oai (twilio_api_v2010)','version':'2010-04-01','operations':sorted(set(tw))},open(out+'twilio.json','w'),separators=(',',':'))
rs=[];cur=None
for l in open(M+'/resend.yaml'):
    m=re.match(r"  ['\"]?(/[^'\":]*)['\"]?:$",l)
    if m: cur=m.group(1)
    m=re.match(r'    (get|post|delete|patch|put):',l)
    if m and cur: rs.append(m.group(1).upper()+' '+cur)
    if re.match(r'\S',l) and not l.startswith('paths'): cur=None
json.dump({'source':'https://github.com/resend/resend-openapi','version':'','operations':sorted(set(rs))},open(out+'resend.json','w'),separators=(',',':'))
print(len(ops),len(pp),len(tw),len(rs))
def yamlops(path, base=''):
    ops=[];cur=None;inp=False
    for l in open(path,errors='replace'):
        if re.match(r'[^\s#]',l): inp=l.startswith('paths')
        if not inp: cur=None; continue
        l=l.rstrip('\r\n')
        m=re.match(r"\s{2}['\"]?(/[^'\":]*)['\"]?:\s*$",l)
        if m: cur=base+m.group(1); continue
        m=re.match(r"\s{4}(get|post|delete|patch|put):\s*$",l)
        if m and cur: ops.append(m.group(1).upper()+' '+cur)
    return sorted(set(ops))
def w(n,src,ver,ops,scope=''):
    json.dump({'source':src,'version':ver,'scope':scope,'operations':ops},open(out+n+'.json','w'),separators=(',',':')); print(n,len(ops),ops[:2])
import glob
sg=sorted({o for f in glob.glob(M+'/sg/*.yaml') for o in yamlops(f)}); w('sendgrid','https://github.com/twilio/sendgrid-oai','v3',sg)
# server.yml leaves out the Message Streams and Suppressions APIs; they are
# listed from their developer docs pages.
pmx=['GET /message-streams','GET /message-streams/{stream_ID}','PATCH /message-streams/{stream_ID}','POST /message-streams','POST /message-streams/{stream_ID}/archive','POST /message-streams/{stream_ID}/unarchive','GET /message-streams/{stream_id}/suppressions/dump','POST /message-streams/{stream_id}/suppressions','POST /message-streams/{stream_id}/suppressions/delete']
w('postmark','https://postmarkapp.com/swagger/server.yml, plus the Message Streams and Suppressions APIs (https://postmarkapp.com/developer/api/message-streams-api, https://postmarkapp.com/developer/api/suppressions-api), which server.yml leaves out','1.0.0',sorted(set(yamlops(M+'/pmsw.json'))|set(pmx)),'server API')
s=json.load(open(M+'/ses.json')); w('ses','https://github.com/boto/botocore (sesv2)','2019-09-27',sorted(o['http']['method']+' '+o['http']['requestUri'] for o in s['operations'].values()))
mg=sorted(set(a+' '+b for a,b in re.findall(r'\[(GET|POST|PUT|DELETE|PATCH) (/[^\]]+)\]',open(M+'/mailgun.md').read()))); w('mailgun','https://documentation.mailgun.com/docs/mailgun/api-reference','',mg,'the Messages section of the API reference')
sq=json.load(open(M+'/square.json'))
sqv=[h['type'] for h in sq.get('x-fern-global-headers',[]) if h.get('header')=='Square-Version']
w('square','https://github.com/square/connect-api-specification',re.sub(r'literal<"(.*)">',r'\1',sqv[0]) if sqv else '',sorted({m.upper()+' '+p for p,v in sq['paths'].items() for m in v if m in('get','post','put','delete','patch')}))
bt=open(M+'/braintree.graphql').read()
def gqlfields(t):
    b=re.search(r'\ntype '+t+r' \{([\s\S]*?)\n\}',bt).group(1); b=re.sub(r'"""[\s\S]*?"""','',b)
    return re.findall(r'\n  (\w+)[\(:]',b)
w('braintree','https://github.com/braintree/graphql-api','',sorted(['query '+f for f in gqlfields('Query')]+['mutation '+f for f in gqlfields('Mutation')]),'the GraphQL API (Query and Mutation fields)')
ad=json.load(open(M+'/adyen.json')); adv=re.sub(r'.*(/v\d+)$',r'\1',ad['servers'][0]['url'])
w('adyen','https://github.com/Adyen/adyen-openapi',str(ad['info']['version']),sorted({m.upper()+' '+adv+p for p,v in ad['paths'].items() for m in v if m in('get','post','put','delete','patch')}),'the Checkout API (CheckoutService-v'+str(ad['info']['version'])+'.json)')
import yaml
pd=yaml.safe_load(open(M+'/paddle.yaml'))
w('paddle','https://github.com/PaddleHQ/paddle-openapi',str(pd['info']['version']),sorted({m.upper()+' '+p for p,v in pd['paths'].items() for m in v if m in('get','post','put','delete','patch')}),'the Billing API')
mo=yaml.load(open(M+'/mollie.yaml'),Loader=yaml.BaseLoader)  # BaseLoader: the spec has dates PyYAML cannot read
w('mollie','https://github.com/mollie/openapi',str(mo['info']['version']),sorted({m.upper()+' '+p for p,v in mo['paths'].items() for m in v if m in('get','post','put','delete','patch')}),'the Mollie API (specs.yaml)')
