import * as webpush from 'web-push';

export async function createPush(db) {
  await db.query("INSERT INTO meta(k,v) VALUES('vapid',$1) ON CONFLICT DO NOTHING", [JSON.stringify(webpush.generateVAPIDKeys())]);
  const [{ v }] = await db.query("SELECT v FROM meta WHERE k='vapid'");
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', v.publicKey, v.privateKey);
  let lastSent = 0;
  return {
    publicKey: v.publicKey,
    async subscribe(userId, sub) {
      await db.query(`INSERT INTO push_subs(endpoint,user_id,sub) VALUES($1,$2,$3)
        ON CONFLICT (endpoint) DO UPDATE SET user_id=$2, sub=$3`, [sub.endpoint, userId, JSON.stringify(sub)]);
    },
    async wicket(b) {
      if (Date.now() - lastSent < 30000) return;
      lastSent = Date.now();
      const payload = JSON.stringify({ title: 'WICKET!', body: `${b.wicket.player} ${b.wicket.kind}. ${b.battingTeam} ${b.score.runs}/${b.score.wickets}` });
      for (const row of await db.query('SELECT endpoint, sub FROM push_subs LIMIT 1000')) {
        webpush.sendNotification(row.sub, payload, { TTL: 60 }).catch((e) => {
          if (e.statusCode === 404 || e.statusCode === 410) db.query('DELETE FROM push_subs WHERE endpoint=$1', [row.endpoint]);
        });
      }
    },
  };
}

// Only known browser push services, so a subscription can't be used to make the server call arbitrary URLs.
export const validEndpoint = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/.test(x.hostname);
  } catch { return false; }
};
