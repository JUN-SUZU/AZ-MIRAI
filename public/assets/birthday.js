'use strict';
function birthdayAge(birthday, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday || '')) return null;
  const d = new Date(`${birthday}T00:00:00Z`);
  if (Number.isNaN(+d) || d.toISOString().slice(0, 10) !== birthday || d > now || now.getUTCFullYear() - d.getUTCFullYear() > 120) return null;
  let value = now.getUTCFullYear() - d.getUTCFullYear();
  if (now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate())) value--;
  return value;
}
function birthdayGuidance(value, now = new Date()) {
  const age = birthdayAge(value, now);
  if (!value) return { valid: false, message: '', age };
  if (age === null) return { valid: false, age, message: '生年月日を確認してください。未来の日付や存在しない日付は指定できません。' };
  if (age < 10) {
    const joke = age < 2 ? 'おめでとう！初めての誕生日入力かもね？ あ、キーボード食べないでね～🍭' : age < 5 ? 'お誕生日を教えてくれる？ 魔法の数字だから、間違えないようにね✨' : '誕生日を教えてくれる？ 秘密にしないでね！ さあ、本当の日を入れてみて！';
    return { valid: false, age, message: `${joke}\n入力した生年月日では ${age} 歳になります。カレンダーの年が今年のままになっていませんか？ 生まれた年から確認してください。` };
  }
  if (age < 13) return { valid: true, age, message: `入力した生年月日では ${age} 歳になります。この内容で送信できます。サーバーの最低年齢に満たない場合、認証ロールは付与されません。` };
  return { valid: true, age, message: '' };
}
if (typeof module !== 'undefined') module.exports = { birthdayAge, birthdayGuidance };
