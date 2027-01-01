// The page templates a board can start from.
window.__devtool_part('board/templates', ['board/model', 'board/stencils'], function(model, stencils) {
  'use strict';

  var TEMPLATES = {
    blank: { label: 'Blank', build: function() { return model.create({ name: 'Untitled board' }); } },
    landing: { label: 'Landing page', build: function() {
      var d = model.create({ name: 'Landing page' });
      var hero = stencils.container('grid', { name: 'Hero', style: { display: 'grid', gridTemplateColumns: '1fr', gap: '24px', alignItems: 'center' },
        at: { tablet: { gridTemplateColumns: '1fr 1fr' } } });
      var copy = stencils.container('stack', { name: 'Hero copy' });
      copy.children.push(stencils.stencil('heading', { text: 'Ship your idea faster' }),
        stencils.stencil('paragraph'), stencils.container('row', { name: 'CTAs', children: [stencils.stencil('button', { text: 'Get started', variant: 'primary' }), stencils.stencil('button', { text: 'See demo' })] }));
      hero.children.push(copy, stencils.stencil('image', { text: 'Product shot', style: { minHeight: '280px' } }));
      var features = stencils.container('grid', { name: 'Features', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' } });
      ['Fast', 'Secure', 'Collaborative'].forEach(function(t) { features.children.push(stencils.stencil('card', { text: t })); });
      d.root.children.push(stencils.stencil('navbar'), hero, stencils.stencil('heading', { text: 'Why teams choose us', style: { textAlign: 'center' } }), features, stencils.stencil('footer'));
      return d;
    } },
    dashboard: { label: 'Dashboard', build: function() {
      var d = model.create({ name: 'Dashboard' });
      d.root.style = { display: 'grid', gridTemplateColumns: '1fr', gap: '16px', padding: '16px', minHeight: '600px' };
      d.root.at = { desktop: { gridTemplateColumns: '220px 1fr' } };
      var main = stencils.container('stack', { name: 'Main' });
      var stats = stencils.container('grid', { name: 'Stats', style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' },
        at: { tablet: { gridTemplateColumns: 'repeat(4, 1fr)' } } });
      ['Revenue', 'Users', 'Orders', 'Churn'].forEach(function(t) { stats.children.push(stencils.stencil('card', { text: t, items: '1,234' })); });
      main.children.push(stencils.container('row', { name: 'Header', children: [stencils.stencil('heading', { text: 'Overview', style: { flex: '1' } }), stencils.stencil('search')] }),
        stats, stencils.stencil('chart', { text: 'Revenue over time', style: { minHeight: '240px' } }), stencils.stencil('table'));
      d.root.children.push(stencils.stencil('sidebar'), main);
      return d;
    } },
    signin: { label: 'Sign in', build: function() {
      var d = model.create({ name: 'Sign in' });
      d.root.style = { display: 'grid', placeItems: 'center', padding: '24px', minHeight: '600px' };
      var card = stencils.container('box', { name: 'Sign-in card', style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '100%', maxWidth: '380px' } });
      card.children.push(stencils.stencil('heading', { text: 'Welcome back' }), stencils.stencil('input', { text: 'Email' }),
        stencils.stencil('input', { text: 'Password', items: '••••••••' }), stencils.stencil('checkbox'),
        stencils.stencil('button', { text: 'Sign in', variant: 'primary', style: { width: '100%' } }), stencils.stencil('link', { text: 'Forgot password?' }));
      d.root.children.push(card);
      return d;
    } },
    settings: { label: 'Settings', build: function() {
      var d = model.create({ name: 'Settings' });
      var form = stencils.container('grid', { name: 'Form', style: { display: 'grid', gridTemplateColumns: '1fr', gap: '16px' },
        at: { tablet: { gridTemplateColumns: '1fr 1fr' } } });
      form.children.push(stencils.stencil('input', { text: 'First name', items: 'Ada' }), stencils.stencil('input', { text: 'Last name', items: 'Lovelace' }),
        stencils.span(stencils.stencil('input', { text: 'Email' }), '1 / -1'), stencils.stencil('select', { text: 'Language', items: 'English' }),
        stencils.stencil('select', { text: 'Time zone', items: 'UTC' }), stencils.span(stencils.stencil('toggle', { text: 'Email notifications' }), '1 / -1'));
      d.root.children.push(stencils.stencil('heading', { text: 'Settings' }), stencils.stencil('tabs', { items: 'Profile\nAccount\nBilling\nNotifications' }), form,
        stencils.container('row', { name: 'Actions', style: { display: 'flex', gap: '12px', justifyContent: 'flex-end' },
          children: [stencils.stencil('button', { text: 'Cancel' }), stencils.stencil('button', { text: 'Save changes', variant: 'primary' })] }));
      return d;
    } },
    pricing: { label: 'Pricing', build: function() {
      var d = model.create({ name: 'Pricing' });
      var tiers = stencils.container('grid', { name: 'Tiers', style: { display: 'grid', gridTemplateColumns: '1fr', gap: '16px' },
        at: { tablet: { gridTemplateColumns: 'repeat(3, 1fr)' } } });
      [['Starter', '$0'], ['Pro', '$29'], ['Team', '$99']].forEach(function(t, i) {
        var c = stencils.container('box', { name: t[0] });
        c.children.push(stencils.stencil('heading', { text: t[0] }), stencils.stencil('heading', { text: t[1] + '/mo' }),
          stencils.stencil('list', { items: 'Feature one\nFeature two\nFeature three' }),
          stencils.stencil('button', { text: 'Choose ' + t[0], variant: i === 1 ? 'primary' : undefined }));
        tiers.children.push(c);
      });
      d.root.children.push(stencils.stencil('navbar'), stencils.stencil('heading', { text: 'Simple pricing', style: { textAlign: 'center' } }),
        stencils.stencil('radio', { items: 'Monthly\nYearly (save 20%)' }), tiers, stencils.stencil('footer'));
      return d;
    } },
    listdetail: { label: 'List + detail', build: function() {
      var d = model.create({ name: 'List and detail' });
      d.root.style = { display: 'grid', gridTemplateColumns: '1fr', gap: '16px', padding: '16px', minHeight: '600px' };
      d.root.at = { tablet: { gridTemplateColumns: '320px 1fr' } };
      var list = stencils.container('stack', { name: 'List' });
      list.children.push(stencils.stencil('search'), stencils.stencil('list', { items: 'Inbox item one\nInbox item two\nInbox item three\nInbox item four' }), stencils.stencil('pagination'));
      var detail = stencils.container('box', { name: 'Detail' });
      detail.children.push(stencils.container('row', { name: 'Author', children: [stencils.stencil('avatar'), stencils.stencil('heading', { text: 'Subject line' })] }),
        stencils.stencil('scribble', { items: '6' }), stencils.container('row', { name: 'Reply', children: [stencils.stencil('button', { text: 'Reply', variant: 'primary' }), stencils.stencil('button', { text: 'Archive' })] }));
      d.root.children.push(list, detail);
      return d;
    } },
    blog: { label: 'Blog post', build: function() {
      var d = model.create({ name: 'Blog post' });
      var article = stencils.container('stack', { name: 'Article', style: { display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '720px', margin: '0 auto', width: '100%' } });
      article.children.push(stencils.stencil('breadcrumb', { items: 'Blog\nEngineering\nThis post' }), stencils.stencil('heading', { text: 'How we cut build times in half' }),
        stencils.container('row', { name: 'Byline', children: [stencils.stencil('avatar'), stencils.stencil('paragraph', { text: 'Jane Doe · 6 min read' })] }),
        stencils.stencil('image', { text: 'Cover image', style: { minHeight: '260px' } }), stencils.stencil('scribble', { items: '5' }),
        stencils.stencil('heading', { text: 'The problem' }), stencils.stencil('scribble', { items: '4' }));
      d.root.children.push(stencils.stencil('navbar'), article, stencils.stencil('footer'));
      return d;
    } },
    checkout: { label: 'Checkout', build: function() {
      var d = model.create({ name: 'Checkout' });
      var cols = stencils.container('grid', { name: 'Columns', style: { display: 'grid', gridTemplateColumns: '1fr', gap: '24px' },
        at: { desktop: { gridTemplateColumns: '2fr 1fr' } } });
      var form = stencils.container('stack', { name: 'Payment' });
      form.children.push(stencils.stencil('heading', { text: 'Payment' }), stencils.stencil('input', { text: 'Card number', items: '1234 5678 9012 3456' }),
        stencils.container('grid', { name: 'Expiry + CVC', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' },
          children: [stencils.stencil('input', { text: 'Expiry', items: 'MM / YY' }), stencils.stencil('input', { text: 'CVC', items: '123' })] }),
        stencils.stencil('checkbox', { text: 'Save card for next time' }));
      var summary = stencils.container('box', { name: 'Summary' });
      summary.children.push(stencils.stencil('heading', { text: 'Order summary' }), stencils.stencil('table', { items: 'Item | Price\nPlan | $29\nTax | $2.90\nTotal | $31.90' }),
        stencils.stencil('button', { text: 'Pay now', variant: 'primary', style: { width: '100%' } }));
      cols.children.push(form, summary);
      d.root.children.push(stencils.stencil('navbar', { items: '' }), cols);
      return d;
    } }
  };

  return {
    TEMPLATES: TEMPLATES
  };
});
