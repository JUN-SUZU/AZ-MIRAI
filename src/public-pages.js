'use strict';
const express = require('express');
const { z, ZodError } = require('zod');
const { HttpError } = require('./security');
const { publicRelease } = require('./extension-downloads');
const pages = [
  ['extensions', 'ブラウザ拡張機能', '認証と接続情報をバックグラウンドで更新する拡張機能をダウンロードできます。'],
  ['privacy', 'プライバシーポリシー', '認証に使う情報と、保存・削除の扱い。'],
  ['terms', '利用規約', 'ご利用の条件と、コミュニティを守るための約束。'],
  ['safety', '安全のためのガイドライン', 'サーバーの設定と、問題が起きたときの対応。'],
  ['donate', '寄付・支援', '継続した運営への支援について。'],
  ['contact', 'お問い合わせ', '運営者への相談、不具合の報告、データに関するご依頼。'],
  ['sitemap', 'サイトマップ', '必要なページを見つけるための一覧。']
];
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const externalLink = (url, label) => `<a href="${escape(url)}" rel="external noreferrer">${escape(label)}</a>`;
const section = (id, title, body) => `<section id="${id}" aria-labelledby="${id}-title"><h2 id="${id}-title">${title}</h2>${body}</section>`;
const p = text => `<p>${text}</p>`;
const list = items => `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`;
function extensionPage(config, directory) {
  const release = publicRelease(config, directory);
  const labels = { chromium: 'Chrome・Edge・Brave・Opera・Vivaldi', firefox: 'Firefox', safari: 'Safari' };
  const cards = ['chromium', 'firefox', 'safari'].map(target => {
    const item = release?.packages.find(value => value.target === target), store = config[`EXTENSION_${target.toUpperCase()}_STORE_URL`];
    const description = target === 'safari' ? 'macOSとXcodeでアプリへ変換する開発用ZIPです。そのままSafariへインストールするファイルではありません。' : target === 'firefox' ? '一時的なアドオンとして読み込む開発用ZIPです。通常インストールと自動更新にはMozillaの署名・公開が必要です。' : 'ZIPを展開し、拡張機能管理画面から「展開して読み込み」で追加します。';
    const download = item ? `<a class="button ${store ? 'subtle' : 'primary'}" href="${item.downloadUrl}" download>${target === 'safari' ? 'Safari変換用ZIP' : '開発用ZIP'}をダウンロード</a>` : '<p class="notice">ダウンロードの準備中です。</p>';
    return `<section class="card extension-download" aria-labelledby="download-${target}"><h2 id="download-${target}">${labels[target]}</h2>${item ? `<p class="badge light">バージョン ${escape(item.version)} · ${Math.ceil(item.bytes / 1024)} KB</p>` : ''}<p>${description}</p><div class="extension-actions">${store ? `<a class="button primary" href="${escape(store)}" rel="external noreferrer">${target === 'safari' ? 'App Store' : '公式ストア'}からインストール</a>` : ''}${download}</div><p class="hint">${store ? 'ストアからインストールした版は、ブラウザ・OSのストア更新設定に従って更新されます。' : 'ストア版は現在準備中です。このZIPから読み込んだ版は手動更新です。'}</p>${item ? `<details><summary>ファイルのSHA-256</summary><code class="extension-checksum">${item.sha256}</code></details>` : ''}</section>`;
  }).join('');
  return section('features', '画面を開かずに認証を更新', p('初回のメンバー登録と拡張機能の連携後は、専用APIで認証日時と現在の接続情報を定期更新します。認証ページ・タブ・通知を開かず、人間確認や認証コードの入力を要求しません。接続に失敗した場合もバックグラウンドで再試行します。')) + `<div class="extension-downloads">${cards}</div>` +
    section('install', 'ZIP版のインストール', '<ol><li>利用するブラウザのZIPをダウンロードし、保存場所を決めて展開します。</li><li>Chromium系は拡張機能管理画面のデベロッパーモードを有効にし、展開したフォルダを読み込みます。Vivaldiは <code>vivaldi://extensions</code> を開きます。Firefoxは <code>about:debugging#/runtime/this-firefox</code> で一時的なアドオンとして <code>manifest.json</code> を選びます。SafariはmacOSとXcodeでアプリへの変換が必要です。</li><li>このサイトで初回のメンバー認証を済ませ、拡張機能にサイトURLと更新間隔を設定し、自動再認証を有効にして保存します。初回設定時だけ、このサイトへのアクセスを許可します。</li><li>約1分後に最初の更新を開始します。初期値は60分間隔です。ブラウザ終了中・スリープ中は実行できません。</li></ol>' + p(`このサイトのURL：<code class="extension-checksum">${escape(config.APP_URL)}</code>`) + p('初回の自動連携ができない場合だけ、アカウント画面の「拡張機能の連携」で発行したキーを初期設定に保存してください。')) +
    section('updates', 'バージョンの更新', p('現在のZIP版は、ここから最新版を取得し、同じフォルダへ上書きして拡張機能管理画面で再読み込みします。保存済みの設定を引き継ぐため、削除して再インストールせず同じフォルダを更新してください。') + p('ストア公開後は、このページに公式ストアへのインストールボタンを表示します。ストアからインストールした版は各ストアの標準機能で自動更新します。ZIP展開版やFirefoxの一時インストール版が、設定変更だけでストア版へ切り替わることはありません。')) +
    section('privacy', '権限と情報の取り扱い', p('常時権限は定期実行とローカル保存だけです。サイトへのアクセスは初期設定で許可したホストに限ります。生年月日・Cookie・接続元IPの値を拡張機能に保存せず、再認証専用の連携キーをローカル保存します。連携はアカウント画面から解除できます。') + p('HTTPでは連携キーを含む通信が暗号化されません。<a href="/privacy/">プライバシーポリシー</a>と、ZIP同梱の <code>PRIVACY.md</code> もご確認ください。'));
}

function pageContent(config, extensionDirectory) {
  const operator = escape(config.PUBLIC_OPERATOR_NAME || 'AZ-MIRAI 運営者');
  const risk = config.IP_RISK_MODE || 'disabled';
  const provider = risk === 'disabled'
    ? 'このサイトでは外部 IP 判定サービスを使用していません。'
    : risk === 'free'
      ? 'このサイトは ip-api の無料版を使用します。接続元 IP を HTTP で送信するため、通信経路上での閲覧・改変を防ぐことはできません。取得した国・地域と VPN・プロキシの推定結果を認証条件に使います。'
      : risk === 'pro'
        ? 'このサイトは ip-api Pro を使用します。接続元 IP を HTTPS で送信し、国・地域と VPN・プロキシの推定結果を認証条件に使います。'
        : 'このサイトは運営者が指定した外部 IP 判定サービスを使用します。接続元 IP を HTTPS で送信し、国・地域と VPN・プロキシの推定結果を認証条件に使います。提供元の詳細は運営者へお問い合わせください。';
  const contacts = [
    config.PUBLIC_CONTACT_EMAIL && `<li><strong>メール</strong><div id="contact-email" data-sitekey="${escape(config.TURNSTILE_SITE_KEY)}"><p>メールアドレスは、人間確認後に表示できます。</p><button id="contact-email-start" type="button" class="button subtle" aria-describedby="contact-email-status">メールアドレスを表示する</button><div id="contact-email-captcha" aria-label="メールアドレス表示の人間確認" hidden></div><p id="contact-email-status" class="hint" role="status">ボタンを押して人間確認を進めてください。</p><p id="contact-email-result" hidden></p><noscript><p>メールアドレスの表示には JavaScript と人間確認が必要です。サポートコミュニティや問い合わせフォームもご利用いただけます。</p></noscript></div></li>`,
    config.PUBLIC_SUPPORT_URL && `<li><strong>サポートコミュニティ</strong>${p(externalLink(config.PUBLIC_SUPPORT_URL, 'サポートに参加する'))}</li>`,
    config.PUBLIC_CONTACT_FORM_URL && `<li><strong>問い合わせフォーム</strong>${p(externalLink(config.PUBLIC_CONTACT_FORM_URL, '外部フォームを開く'))}</li>`,
    config.PUBLIC_ISSUES_URL && `<li><strong>不具合報告</strong>${p(externalLink(config.PUBLIC_ISSUES_URL, '公開の不具合報告先を開く'))}<p>誰でも読める可能性があります。個人情報や秘密情報は投稿しないでください。</p></li>`
  ].filter(Boolean);
  return {
    extensions: extensionPage(config, extensionDirectory),
    privacy: [
      section('purpose', '1. 運営主体と利用目的', p(`このサイトは ${operator} が運営します。Discord のメンバー認証、認証ロールの管理、迷惑行為への対応、不正利用の防止、操作の確認とお問い合わせ対応のために情報を取り扱います。`) + p('お問い合わせ窓口は <a href="/contact/">お問い合わせページ</a> に掲載します。')),
      section('data', '2. 取り扱う情報', list([
        '<strong>Discord のアカウント情報：</strong>ユーザー ID、ユーザー名、表示名、アバター情報。ログイン時に取得します。メール取得の権限は要求しません。',
        '<strong>認証の登録情報：</strong>自己申告の生年月日・言語、年齢、初回と現在の認証日時。生年月日は暗号化して保存します。旧版からの移行情報がある場合は、旧認証日の記録も保持します。',
        '<strong>二段階認証：</strong>設定した場合、認証アプリ用の秘密鍵を暗号化して保存し、使用済みコードの再利用を防ぐ情報を保持します。',
        '<strong>拡張機能の連携：</strong>利用する場合、再認証専用キーのハッシュ、本人のID、連携ID、作成日時・最終利用日時を保存します。生のキーは拡張機能内に保存し、サーバーのDBには保存しません。初回連携後は専用APIで認証日時と接続判定を更新し、認証ページや操作要求を表示しません。',
        '<strong>接続情報：</strong>接続元 IP はリクエストの処理、通信回数の制限、人間確認、設定されている場合の IP 判定に使用します。アプリの DB に平文 IP は保存せず、判定結果・IP 由来の HMAC やハッシュを用途に応じて保存します。',
        '<strong>サーバーと運用情報：</strong>サーバー・ロール・チャンネル・操作対象の ID、保護設定、認証免除、同期結果、操作履歴、ブラックリストの理由・検出元・回数等。',
        '<strong>管理サーバーの索引：</strong>登録済みユーザーの Discord ID と、管理できるサーバー ID・所有者／管理者の区分、サーバー名・人数・更新時刻を保存し、ダッシュボードの一覧表示に利用します。権限変更などに応じて再作成し、登録情報の削除や BOT の脱退時に該当索引を削除します。',
        '<strong>運営者からの全体連絡：</strong>連絡本文、宛先、配信経路、配信結果を保存します。通常の Discord メッセージ本文をアプリの DB に蓄積する機能はありません。'
      ]) + p(config.ENABLE_MESSAGE_CONTENT === 'true' ? 'スパム検出のため Discord メッセージ本文を受信して処理します。サーバー側でも機能が有効な場合、該当メッセージの削除、タイムアウト、ブラックリスト登録、管理者への通知を行います。通常の本文自体は保存しません。' : 'このサイトでは Message Content を使うスパム検出機能を無効にしています。')),
      section('sharing', '3. 外部サービスと情報の共有', list([
        'Discord：ログイン、アカウント・サーバーの確認、ロールの変更、メッセージ通知等に利用します。' + externalLink('https://discord.com/privacy', 'Discord のプライバシーポリシー'),
        'Cloudflare Turnstile：ウェブ画面でのメンバー認証とメール窓口の表示のための人間確認に利用します。連携済み拡張機能のバックグラウンド更新では利用しません。確認トークンと接続元 IP を検証サービスへ送信します。ブラウザーから Cloudflare への通信も発生します。' + externalLink('https://www.cloudflare.com/privacypolicy/', 'Cloudflare のプライバシーポリシー'),
        provider + (['free', 'pro'].includes(risk) ? ' ' + externalLink('https://ip-api.com/docs/legal', 'ip-api のポリシー') : ''),
        'サーバー管理者は自身が管理するサーバーの設定・運用履歴を、サイト運営者は全体管理のための情報を確認できます。ブラックリストの判定は、照合を有効にした参加サーバーの認証ロール条件に共通して適用されます。',
        '連絡先・寄付先などの外部リンクを利用した場合は、リンク先の規約と個人情報の扱いも確認してください。'
      ]) + p('取得情報を AI の学習に利用する機能はありません。法令に基づく適切な要請への対応が必要になる場合があります。')),
      section('retention', '4. 保存期間と認証期限', list([
        'アカウント、初回認証情報、暗号化した生年月日、言語、二段階認証、サーバー設定、ブラックリストは、期限切れだけを理由に削除せず保持します。',
        '拡張機能の連携は固定の期限を設けず保持します。本人がアカウント画面から解除した場合、二段階認証の設定変更時、登録情報の削除時に無効になります。監査や認証の保存期限だけでは削除しません。',
        `認証ロールの資格は認証後 ${config.VERIFICATION_DAYS} 日間です。期限切れでも登録情報は残り、再認証に使用します。`,
        `国・VPN 判定と IP 判定キャッシュは、最終更新から ${config.AUDIT_RETENTION_DAYS} 日経過後に定期削除します。監査ログも ${config.AUDIT_RETENTION_DAYS} 日経過後に削除します。`,
        `完了した管理操作の理由・結果、全体連絡の本文・宛先・結果は、完了から ${config.AUDIT_RETENTION_DAYS} 日経過後に削除します。配信中・結果を確定できない操作は確認のため保持します。`,
        `ログインセッションの有効時間は ${config.SESSION_HOURS} 時間、二段階認証待機と OAuth の確認情報は 5 分です。期限後に定期削除します。`,
        '期限の整理は原則として毎時実行します。Discord に送信済みのメッセージ、元の移行ファイル、バックアップ、プロキシのアクセスログは、この DB の自動削除とは別の管理対象です。'
      ])),
      section('cookies', '5. Cookie と情報の保護', p('ログインの維持と OAuth のリクエスト確認に Cookie を使用します。広告のための追跡 Cookie は実装していません。ブラウザーの Cookie を削除すると再ログインが必要になります。') + p('アクセス権限、暗号化、操作の記録等によって情報の保護に努めます。インターネット通信や外部サービスの利用に、完全な安全性を保証するものではありません。')),
      section('requests', '6. 確認・訂正・削除のご相談', p('生年月日・言語はログイン後のメンバー認証画面で変更できます。登録情報の確認・削除、誤ったブラックリストへの異議などは <a href="/contact/">運営者へご相談ください</a>。対象アカウントと依頼内容の確認を行います。公開の場に生年月日や身分証を投稿しないでください。') + p('運営者が登録情報を削除すると、初回認証情報・二段階認証・セッション・拡張機能の連携も削除され、再登録が必要になります。サーバーの認証免除、ブラックリスト、監査、バックアップ、Discord 上の投稿は同時には削除されません。対応範囲と保管状況を確認してご案内します。')),
      section('changes', '7. 変更について', p('サービスの機能や情報の取り扱いが変わる場合、このページを更新し、重要な変更はサイトまたは BOT の連絡等で案内します。'))
    ].join(''),
    terms: [
      section('eligibility', '1. 利用条件', p('AZ-MIRAI は Discord のメンバー認証とサーバー保護を補助するサービスです。本規約と <a href="/privacy/">プライバシーポリシー</a> を確認し、同意のうえ利用してください。') + p(`${externalLink('https://discord.com/terms', 'Discord の利用規約')} が定める 13 歳以上かつ居住地域の最低年齢などの利用条件を満たす必要があります。未成年者は、適用される法令と Discord の条件に従い、保護者の同意等を得てください。入力画面で 10〜12 歳の情報を送信できても、Discord の利用を許可するものではありません。`)),
      section('verification', '2. 認証とサーバー管理', p('年齢・言語は自己申告です。認証は身分証による本人確認や、安全な人物であることの保証ではありません。サーバーの条件に合う場合に認証ロールが反映されます。認証を更新しない場合や条件を満たさなくなった場合はロールが解除されることがあります。') + p('サーバー管理者は BOT の権限、認証ロール、最低年齢、地域・VPN などの条件、通知先と認証免除を確認してください。誤設定や判定への異議は管理者または運営者へ相談できます。VPN 制限の適用は各サーバーに保存された条件によります。')),
      section('prohibited', '3. 禁止事項', list([
        '法令、Discord の規約、参加サーバーのルールに違反する行為。',
        'スパム、大量メンション、詐欺、嫌がらせ、個人情報の無断公開、なりすまし。',
        '他人のアカウント・Cookie・認証コードを利用する行為、虚偽情報による認証、権限のない設定変更。',
        'サービスへの不正アクセス、過負荷を与える行為、認証の妨害。脆弱性を見つけた場合は詳細を公開する前に運営者へ連絡してください。'
      ])),
      section('moderation', '4. 迷惑行為への対応', p('有効な保護設定に従い、ロールの付与・解除、該当メッセージの削除、タイムアウト、ブラックリスト照合等を行います。ブラックリストは照合を有効にした他の参加サーバーにも影響します。誤判定と思われる場合は運営者へお問い合わせください。') + p('不正利用や運用上の必要がある場合、運営者が登録情報の削除や BOT のサーバー脱退を行うことがあります。')),
      section('availability', '5. 提供の変更・停止と責任', p('保守、障害、外部サービスの制限等により、機能の変更や提供の中断・終了が生じる場合があります。すべての迷惑行為の防止、外部サービスの継続、通知やロール反映の即時性を保証するものではありません。') + p('運営者と利用者の責任は適用される法令に従います。本規約は、法令上免除・制限できない運営者の責任を免除するものではありません。')),
      section('support', '6. 寄付とお問い合わせ', p('寄付は任意です。寄付によって認証条件を免除したり、問い合わせ対応の優先順位を変更したりすることはありません。外部の寄付サービスを利用する場合は、その条件を確認してください。') + p('ご相談は <a href="/contact/">お問い合わせ</a>、安全に利用するための手順は <a href="/safety/">安全ガイド</a> をご覧ください。規約を変更する場合はこのページを更新し、重要な変更を案内します。'))
    ].join(''),
    safety: [
      section('setup', '1. 導入時に設定すること', list([
        '認証用ロールを作成し、BOT のロールをその上に置きます。認証用ロールへ管理者権限を付けず、BOT にも必要な権限だけを与えます。',
        '未認証・認証済みメンバーが閲覧できるチャンネルを Discord 側で確認し、テスト用アカウント等で実際の表示を確かめます。',
        'ダッシュボードで認証ロール、年齢・言語・地域・VPN 条件、ブラックリスト照合、二段階認証、認証免除を確認します。',
        '通知先チャンネルを管理者だけが読める場所に設定するか、所有者 DM を受け取れるようにします。スパム検出には運営者側の有効化と BOT の権限も必要です。',
        '保護を有効にして保存し、概要で権限不足や同期失敗がないことを確認します。'
      ])),
      section('account', '2. アカウントと認証を守る', p('Discord と AZ-MIRAI の両方で二段階認証を設定し、端末と認証アプリを安全に管理してください。BOT トークン、Cookie、認証コード、QR コード、秘密鍵を他人へ渡さないでください。運営者を名乗る相手から送られたリンクも、ホスト名と正規の案内を確認します。') + p('年齢・言語・IP 判定は補助情報です。認証済みの相手であっても、送金やファイルの実行を急がせる要求には応じず内容を確認してください。')),
      section('incident', '3. 迷惑行為や事故が起きたら', list([
        'まずサーバー管理者が権限や招待を確認し、必要に応じてタイムアウト、BAN、チャンネル制限などで被害の拡大を抑えます。',
        '発生時刻、サーバー ID、関係するユーザー ID、メッセージへのリンクを記録します。スクリーンショットを共有する場合は関係のない個人情報を隠します。',
        '<strong>BOT の運営者へも被害を報告してください。</strong>下の <a href="#report">被害報告の手順</a> に沿って、<a href="/contact/">お問い合わせ窓口</a>から連絡します。',
        `${externalLink('https://discord.com/safety/360044103651-reporting-abusive-behavior-to-discord', 'Discord への報告手順')} に従って対象メッセージ等を報告できます。差し迫った危険や犯罪被害は地域の適切な相談窓口へ連絡してください。`,
        '晒し、報復、相手の個人情報の探索は行わないでください。身分証やパスワードを公開の場所へ投稿する必要はありません。'
      ])),
      section('report', '4. BOT 運営者への被害報告', '<ol>' + [
        '<strong>状況と証拠を整理します。</strong>発生時刻、サーバー ID、関係するユーザー ID、被害の内容、メッセージへのリンク、既に行った対応をまとめます。ダッシュボードの操作履歴や BOT の通知・エラーも確認し、関係のない個人情報は隠してください。',
        '<strong>非公開の連絡方法を選びます。</strong><a href="/contact/">お問い合わせページ</a>のフォームまたはメールを使うか、サポート Discord で運営者への非公開の連絡方法を確認してください。公開チャンネルや GitHub Issues に被害者の個人情報・機密の証拠を投稿しないでください。',
        '<strong>BOT 運営者へ報告します。</strong>被害報告であることと、整理した情報を必要な範囲で伝えてください。BOT の自動検出・サーバー管理者への通知だけで、BOT 運営者への被害報告が完了したとは扱わず、上記の窓口から連絡してください。',
        '<strong>追加の確認に対応します。</strong>運営者から確認があれば、同じ窓口で追加情報を伝えます。ブラックリストの誤判定への異議も相談できます。パスワード、Cookie、認証コード、秘密鍵を渡す必要はありません。'
      ].map(item => `<li>${item}</li>`).join('') + '</ol>'),
      section('limits', '5. 判断と見直し', p('VPN・地域の判定は正確でない場合があり、無料 HTTP 判定には通信上の制約もあります。BOT の認証だけで被害を完全に防ぐことはできません。サーバーの条件、免除、管理者権限を定期的に見直し、誤判定時に相談できる手段を案内してください。') + p('相談時の情報と窓口は <a href="/contact/">お問い合わせページ</a> にまとめています。'))
    ].join(''),
    donate: [
      section('support', '運営への支援', p('継続した開発や運営を支えるための寄付・支援は任意です。サービスの利用やお問い合わせのために寄付をする必要はありません。') + (config.PUBLIC_DONATION_URL
        ? `<div class="notice"><p>${externalLink(config.PUBLIC_DONATION_URL, '寄付・支援先を開く')}</p><p>外部サービスへ移動します。支払先、料金、継続支払いの有無、解約・返金条件を確認してください。</p></div>`
        : '<div class="notice"><p>現在、このサイトでは寄付窓口を案内していません。</p></div>')),
      section('conditions', '支援前に確認してください', list([
        '寄付による認証条件の免除や、対応の優先はありません。',
        '支払いはリンク先のサービスで行います。このサイトはカード番号などの決済情報を受け取りません。',
        '返金・解約や決済に関する条件は支援先で確認してください。税制上の寄付控除の対象であることを保証しません。'
      ]) + p('不具合報告や利用方法の改善提案も運営の助けになります。<a href="/contact/">お問い合わせ</a> からご連絡ください。'))
    ].join(''),
    contact: [
      section('operator', '運営者と連絡窓口', p(`<strong>${operator}</strong>`) + (contacts.length
        ? `<ul class="contact-list">${contacts.join('')}</ul>`
        : '<div class="notice"><p>このサイトの運営者の連絡先は、現在掲載されていません。サーバー内の認証設定については、参加している Discord サーバーの管理者へご相談ください。</p></div>') + p('外部のコミュニティやフォームを利用する場合は、リンク先の公開範囲と個人情報の取り扱いを確認してください。')),
      section('include', '相談時に添えていただきたい情報', list([
        '利用方法：困っている操作、画面に表示される案内。',
        '不具合：発生時刻、再現手順、利用したブラウザー、表示されたリクエスト ID。',
        'サーバーの問題：対象のサーバー ID、必要な場合のみ関係するユーザー ID・メッセージへのリンク。',
        'データの確認・削除、ブラックリストの異議：ご本人の Discord ID と希望する対応。本人と対象の確認をお願いする場合があります。'
      ]) + p('パスワード、BOT トークン、Cookie、二段階認証コード、QR コード、秘密鍵、`.env` の内容は送らないでください。生年月日や身分証を公開 issue に投稿しないでください。安全に関する問題は詳細を広く公開する前に非公開の窓口へ相談してください。')),
      section('source', 'ソースコードと関連ページ', (config.PUBLIC_SOURCE_URL
        ? p(externalLink(config.PUBLIC_SOURCE_URL, 'このサイトの稼働版に対応するソースコード'))
        : p('稼働版のソースコードの取得先は、運営者へお問い合わせください。')) + p('<a href="/privacy/">プライバシーポリシー</a>、<a href="/terms/">利用規約</a>、<a href="/safety/">安全ガイド</a> もご確認ください。'))
    ].join(''),
    sitemap: section('pages', 'ページ一覧', `<ul class="sitemap-list"><li><a href="/">トップページ</a><p>AZ-MIRAI の機能と導入の案内。</p></li><li><a href="/dashboard/">ダッシュボード</a><p>Discord ログイン、メンバー認証、アカウント、サーバーの保護設定。操作にはログインが必要です。</p></li>${pages.filter(([id]) => id !== 'sitemap').map(([id, title, description]) => `<li><a href="/${id}/">${title}</a><p>${description}</p></li>`).join('')}</ul>`)
  };
}

function createPublicPagesRouter({ config, db, providers, extensionDirectory }) {
  const router = express.Router();
  const contents = pageContent(config, extensionDirectory);
  for (const [id, title, description] of pages) {
    const nav = pages.map(([key, label]) => `<a href="/${key}/"${key === id ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#142d3c"><title>${title} | AZ-MIRAI</title><meta name="description" content="${description}"><link rel="icon" href="/assets/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/app.css"></head><body class="home"><a class="skip-link" href="#public-main">メインコンテンツへ</a><header class="home-header"><a class="brand" href="/"><img src="/assets/logo.svg" alt="" width="36" height="36">AZ-MIRAI</a><a class="button subtle" href="/dashboard/">ダッシュボードへ</a></header><nav class="public-nav" aria-label="公開ページ">${nav}</nav><main id="public-main" class="public-main" tabindex="-1"><div class="public-heading"><p class="eyebrow">AZ-MIRAI</p><h1>${title}</h1><p class="lead">${description}</p>${['privacy', 'terms', 'safety'].includes(id) ? '<p class="small muted">改定日：2026年10月8日</p>' : ''}</div><article class="public-document">${contents[id]}</article></main><footer class="home-footer site-footer"><span>AZ-MIRAI · Based on MIRAI by JUN-SUZU</span><nav aria-label="サイト案内">${nav}</nav></footer>${id === 'contact' && config.PUBLIC_CONTACT_EMAIL ? '<script src="/assets/contact.js" defer></script>' : ''}</body></html>`;
    router.get(`/${id}/`, (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(html));
  }
  // Keep the address out of public HTML/assets. Only Siteverify can authorize disclosure.
  const emailBody = z.object({ captchaToken: z.string().min(1).max(2048) }).strict();
  router.post('/contact/email', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!config.PUBLIC_CONTACT_EMAIL) throw new HttpError(404, 'メール窓口は設定されていません。');
    if (req.get('origin') !== config.APP_URL) throw new HttpError(403, 'お問い合わせページから操作してください。');
    if (!req.is('application/json')) throw new HttpError(415, 'JSON 形式で送信してください。');
    const result = await db.consumeRateLimit(`contact-email:${req.ip}`, 5, 300);
    if (!result.allowed) {
      const error = new HttpError(429, '表示の要求が多すぎます。しばらく待つか、ほかの窓口をご利用ください。');
      error.retryAfter = result.retryAfter; throw error;
    }
    next();
  }, express.json({ limit: '4kb', strict: true }), async (req, res) => {
    const { captchaToken } = emailBody.parse(req.body);
    if (!await providers.captcha(captchaToken, req.ip, 'contact_email')) throw new HttpError(403, '人間確認に失敗しました。もう一度お試しください。');
    res.json({ email: config.PUBLIC_CONTACT_EMAIL });
  });
  router.use('/contact/email', (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof ZodError ? 400 : error.status || 500;
    const message = error instanceof HttpError ? error.message : status < 500 ? '入力内容を確認してください。' : 'メールアドレスを表示できません。時間をおいて再試行するか、ほかの窓口をご利用ください。';
    res.set('Cache-Control', 'no-store');
    if (Number.isFinite(error.retryAfter)) res.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfter))));
    res.status(status).json({ error: message, requestId: req.requestId });
  });
  router.get(['/antispam', '/antispam/'], (req, res) => res.redirect(301, '/safety/'));
  router.get(['/map', '/map/'], (req, res) => res.redirect(301, '/sitemap/'));
  return router;
}
module.exports = { createPublicPagesRouter };
