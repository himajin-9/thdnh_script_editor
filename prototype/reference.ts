// Manually reviewed against names.json revision. Line numbers refer to api.json source paths.
// Examples are editor-authored expressions, not runtime test results.
type Reference = {
  line: number, args: string[], description: string, returns: string, example: string
}
export const reference = new Map<string,Reference>()
function add(name:string,line:number,args:string[],description:string,returns:string,example:string) {
  reference.set(name,{line,args,description,returns,example})
}
add('CreateShotA1',1483,['X座標','Y座標','速度','角度','弾画像ID','遅延'],
  '座標・速度・角度を指定して通常弾を生成します。','弾のオブジェクトID。生成失敗時は ID_INVALID',
  'let id = CreateShotA1(x, y, 3, 90, shotId, 0);')
add('CreateShotA2',1517,['X座標','Y座標','速度','角度','加速度','最高速度','弾画像ID','遅延'],
  '通常弾を生成し、加速度と最高速度を設定します。','弾のオブジェクトID。生成失敗時は ID_INVALID',
  'let id = CreateShotA2(x, y, 1, 90, 0.1, 4, shotId, 0);')
add('WriteLog',1051,['メッセージ'],'値を文字列に変換してログに出力します。','空の値','WriteLog("開始");')
add('ToString',837,['値'],'値を文字列に変換します。','文字列','WriteLog(ToString(42));')
add('GetCurrentScriptDirectory',999,[],'実行中の行に対応するスクリプトのフォルダを取得します。','文字列',
  'let dir = GetCurrentScriptDirectory();')
add('rand',825,['最小値','最大値'],'指定した範囲の乱数を生成します。メインスレッドで使用します。','実数','let angle = rand(0, 360);')
add('sin',801,['角度（度）'],'度数法の角度から正弦を求めます。','実数','let y = 80 * sin(30);')
add('cos',797,['角度（度）'],'度数法の角度から余弦を求めます。','実数','let x = 80 * cos(30);')
add('tan',805,['角度（度）'],'度数法の角度から正接を求めます。','実数','let slope = tan(45);')
add('acos',809,['値'],'逆余弦を求めます。','角度（度）','let angle = acos(0.5);')
add('asin',813,['値'],'逆正弦を求めます。','角度（度）','let angle = asin(0.5);')
add('atan',817,['値'],'逆正接を求めます。','角度（度）','let angle = atan(1);')
add('atan2',821,['Y成分','X成分'],'成分の符号を考慮して方向を求めます。','角度（度）','let angle = atan2(1, -1);')
add('log',789,['値'],'自然対数を求めます。','実数','let n = log(2);')
add('log10',793,['値'],'常用対数を求めます。','実数','let n = log10(100);')
