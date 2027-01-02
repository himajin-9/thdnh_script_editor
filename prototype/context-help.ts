// Static descriptions only. Keep document names, paths and user input out of hints.
const help:Record<string,string> = {
  'toggle-tree':'左側のファイル一覧を表示または非表示にします。',
  new:'空の原稿を新しいタブで作成します。', open:'原稿ファイルを選んで開きます。',
  folder:'フォルダ内の原稿を一覧にします。複数ファイルの検索や #include の参照に使います。',
  find:'現在の原稿内で文字を探します。', replace:'現在の原稿内で文字を探して書き換えます。',
  save:'現在の原稿を元のファイルに上書きします。初回は保存先を選びます。',
  copy:'元のファイルを残して、別の名前で保存します。',
  split:'編集画面を左右に分けます。同じ原稿を両側に表示すると編集内容も共有されます。',
  compare:'2つの原稿を並べ、追加・削除・変更された部分を確認します。',
  grep:'複数の原稿をまとめて検索し、置換前に変更箇所を確認できます。',
  recover:'保存してある下書きやバックアップから原稿を復旧します。',
  encoding:'次に開く原稿や未開封の include 先に適用します。BOM があれば優先します。',
  'encoding-help':'文字化けした原稿を別の文字コードで読み直したり、本体向けのコピーを保存したりします。',
  'as-ansi':'元のバイト列を Windows の日本語（CP932）として読み直します。',
  'as-utf':'元のバイト列を UTF-8 として読み直します。',
  'convert-copy':'表示中の文字を UTF-16LE（BOM 付き）に変換し、原本を残して保存します。',
  engine:'Windows 版で本体の照合・検査・実行を行います。保存済みログはブラウザ版でも読めます。',
  'ai-export':'原稿と include 先を解析用のテキストにまとめます。外部への送信は行いません。',
  commands:'操作名を検索して実行します。ショートカットを忘れたときにも使えます。',
  settings:'文字サイズ、配色、キー操作、下書きの保存方法などを変更します。',
  'module-enabled':'選んだフォルダを #include の本体基準パスの解決に使います。実行用の本体は「本体連携」で指定します。',
  'module-path':'本体のある場所を入力して、絶対パスの include 先をフォルダ内から探します。',
  reload:'ディスク上の原稿を読み直します。未保存の変更がある場合は先に別名保存してください。',
  backup:'上書きする前の原稿を選び、別の原稿として開きます。',
  snippets:'よく使うコードに名前を付けて保存し、原稿へ挿入できます。',
  dictionary:'本体のバージョンに合わせて関数の引数や説明、入力補完の情報を変更します。',
  migrate:'世代 4 で使うヘッダー、修飾名、文字コードの変更を選び、差分を確認して未保存のコピーを作ります。',
  'migration-version':'未指定なら世代 4 の指定を加えます。世代 3 の指定がある場合は値だけを変えます。',
  'migration-utf8':'改行を保って UTF-8 BOM 付きのコピーにします。先頭行の CP932 指定も差分に含めます。',
  'migration-copy':'差分を反映した未保存タブを開きます。元のタブはそのまま残ります。',
  'migration-cancel':'コピーを作らずに閉じます。Esc キーでも閉じられます。',
  api:'現在の原稿に使う辞書で、関数や定数を名前・説明・引数の数から探します。世代 4 では修飾名と、対応する旧名があればその名前を表示します。Random::Real、Random::Int、Move::SetVelocity、Render::SetTransform に旧名はありません。タスクグループは Task::、プレイモードは System::、攻撃終了の通知・理由や演出待機はステージ系で Attack:: を検索してください。',
  definition:'名前の宣言に移動します。世代別辞書の組み込み名は API 一覧を開きます。世代 4 では do と対になる while の間や、continue から対象のループへ移動できます。定数・列挙子からは先に宣言した箇所へ移動できます。単添字複合代入の演算子からは、演算に使う自作関数や配列の宣言へ移動できます。',
  references:'名前の使用箇所を include 先も含めて探します。世代 4 では同じ登録表の旧名と修飾名をまとめます。',
  symbols:'原稿の宣言や診断を選んで移動できます。原稿の種類の確認や、修飾名の空白の整形もここで行います。',
  'symbols-context':'「自動判定」ではヘッダーを優先します。種類が不明な世代 4 の原稿は共通の関数・定数だけを表示します。ステージのシステム原稿は「ステージ」を選びます。',
  'spacing-apply':'プレビューで確認した空白だけを詰めます。元ファイルは保存するまで変わりません。',
  bookmark:'今の行に目印を付けます。もう一度押すと解除します。',
  position:'行番号を入力してその位置へ移動します。',
  vector:'始点、目標点、角度や速さから弾の直線運動を計算します。',
  'color-picker':'色を選び、RGB や ARGB の値を原稿に挿入します。',
  assets:'原稿で使う画像や音声をプレビューします。',
  'asset-cursor':'カーソル位置の素材パスを手掛かりにプレビューします。',
  'asset-browse':'画像や音声ファイルを直接選んで内容を確認します。',
  'asset-filter':'素材の名前やパスの一部を入力して候補を絞ります。',
  'diff-browse':'比較するファイルを選びます。比較だけでは原稿は書き換わりません。',
  'diff-left':'比較の基準にする原稿を選びます。','diff-right':'変更点を確認したい原稿を選びます。',
  'diff-swap':'比較元と比較先を入れ替え、追加と削除の向きを逆にします。',
  'diff-previous':'ひとつ前の変更箇所に戻ります。','diff-next':'次の変更箇所へ進みます。',
  'ai-mode':'include の位置に本文を展開するか、ファイル単位でまとめるかを選びます。',
  'ai-generate':'現在の原稿から解析用テキストを作り直します。','ai-cancel':'実行中の生成を中止します。',
  'ai-page':'長い出力の表示部分を選びます。コピーや保存では全体が対象です。',
  'ai-accept':'解決できなかった include などの警告を確認した場合だけ有効にしてください。',
  'ai-copy':'生成したテキスト全体をクリップボードにコピーします。',
  'ai-save':'生成したテキスト全体を UTF-8 の新しいファイルに保存します。',
  'vector-mode':'何を入力し、どの値を計算するかを選びます。',
  'vector-rotation':'角度が増える向きを選びます。右方向が 0 度です。',
  'vector-x':'弾の出発点の横位置です。右ほど大きくなります。','vector-y':'弾の出発点の縦位置です。下ほど大きくなります。',
  'vector-angle':'弾が進む方向を度数で指定します。','vector-speed':'1ステップで移動する距離です。',
  'vector-tx':'目標点の横位置です。図のクリックでも指定できます。','vector-ty':'目標点の縦位置です。図のクリックでも指定できます。',
  'vector-steps':'移動する回数です。一定の速さで進む距離の計算に使います。',
  'vector-reset':'座標計算の入力値を初期値に戻します。',
  'color-swatch':'色の選択画面を開きます。','color-hex':'赤・緑・青を #RRGGBB 形式で入力します。',
  'color-a':'不透明度です。0 で透明、255 で不透明になります。',
  'color-r':'赤の強さを 0～255 で指定します。','color-g':'緑の強さを 0～255 で指定します。','color-b':'青の強さを 0～255 で指定します。',
  'color-result':'原稿に反映される値を確認できます。','color-apply':'選んだ色の値を原稿に反映します。',
  'nav-commands':'実行したい操作を名前で探します。','nav-files':'ファイル名で原稿を探して開きます。',
  'nav-lines':'原稿の行番号を指定して移動します。','nav-marks':'目印を付けた行を一覧から選んで移動します。',
  'nav-input':'検索語や行番号を入力し、上下キーで選んで Enter で決定します。',
  'nav-clear':'候補の履歴を消します。ファイルは削除しません。',
  theme:'画面の基本となる明るい配色・暗い配色を選びます。',font:'原稿の表示に使う書体を選びます。',
  spacing:'文字サイズに対する行の高さを調整します。',size:'原稿の文字の大きさを選びます。',
  indent:'タブを何文字分の幅で表示するか選びます。',wrap:'長い行を画面幅で折り返します。ファイルに改行は追加しません。',
  map:'原稿全体を縮小した見取り図を表示します。',drafts:'編集中の下書きを端末内に残します。元の原稿への上書きは行いません。',
  keep:'上書き前のバックアップを何件残すか選びます。',
  category:'色や書体を変えたい構文の種類を選びます。',ink:'選んだ分類の文字色を変更します。',
  tint:'選んだ分類に背景色を付けます。',paper:'選んだ分類の背景色を変更します。',
  bold:'選んだ分類の文字を太くします。',italic:'選んだ分類の文字を斜めにします。',
  surface:'色を変えたい画面の部分を選びます。',swatch:'選択中の画面要素の色を変えます。',
  'reset-color':'選んだ分類だけを標準の表示に戻します。','reset-theme':'カスタマイズした配色を標準に戻します。',
  'reset-keys':'変更したショートカットを標準の割り当てに戻します。','reset-all':'エディタ設定を初期値に戻します。',
  'export-theme':'配色を別の環境でも使えるように書き出します。','export-all':'エディタ設定を JSON ファイルに保存します。',
  import:'書き出しておいた設定ファイルを選んで復元します。',
  term:'複数の原稿から探したい文字を入力します。',replacement:'置き換える文字を入力します。空欄にすると一致した部分を削除します。',
  exclude:'検索から除外するパスの一部をカンマで区切って入力します。',
  regex:'検索語をパターンとして扱います。例として [0-9]+ は連続した数字に一致します。',
  exact:'英字の大文字と小文字を別の文字として検索します。',scan:'一致した場所と置換後の差分を確認します。',
  'cancel-scan':'進行中の検索を中止します。','save-batch':'置換結果をファイルごとに確認してから保存します。',
  apply:'選択した原稿だけに置換を適用します。先に差分を確認してください。',
  'snippet-selection':'原稿で選択中のコードを新しいスニペットの本文に使います。',
  'snippet-export':'登録したスニペットを書き出します。','snippet-import':'JSON から取り込みたいスニペットを選びます。',
  'snippet-filter':'呼び出し名や本文で絞り込みます。','snippet-kind':'見本と登録済みの項目を絞り込みます。',
  'snippet-clear':'検索条件を解除して一覧に戻ります。','snippet-list':'編集や挿入に使う項目を選びます。',
  'snippet-name':'入力補完で呼び出すための名前です。','snippet-body':'原稿に挿入したいコードを入力します。',
  'snippet-delete':'選択した登録済みスニペットを削除します。','snippet-insert':'選んだコードを原稿に挿入します。',
  'snippet-save':'名前と本文を登録します。','snippet-apply':'チェックした項目をスニペットに取り込みます。',
  'dict-profiles':'以前に保存した辞書に切り替えます。','dict-remove':'選択中の辞書を保存一覧から削除します。',
  'dict-load':'本体の engine-api.json や編集用の辞書 JSON を読み込みます。',
  'dict-export':'使用中の辞書を別の環境で使えるように保存します。','dict-reset':'組み込みの辞書に切り替えます。',
  'dict-detect':'本体の source-commit.txt で辞書の対象バージョンを確認します。','dict-forget':'現在の本体との照合を解除します。',
  'dict-bind':'今の本体の版と使用中の辞書を対応付けます。','dict-unbind':'本体の版と辞書の対応付けを外します。',
  'dict-target':'CSV から作る辞書に付ける版名です。','dict-generate':'本体の coverage.csv を元に辞書を作ります。',
  'dict-revision':'編集後の辞書を識別できる版名を入力します。','dict-name':'追加・変更する関数名を入力します。',
  'dict-lookup':'指定した関数を現在の辞書から探して編集欄に読み込みます。',
  'dict-args':'引数を JSON 配列で指定します。引数がないときは [] です。',
  'dict-description':'関数の使い方や注意点を入力します。','dict-returns':'関数が返す値の説明を入力します。',
  'dict-example':'関数を呼び出す短い例を入力します。','dict-preview':'適用前に現在の辞書との差分を確認します。',
  'dict-apply':'確認した変更を辞書に反映します。原稿のコードは変わりません。',
  'api-filter':'名前や説明を使って関数・定数を探します。','api-scope':'検索する範囲を名前だけ、または全文から選びます。',
  'api-kind':'関数だけ、または定数だけに絞ります。','api-arity':'呼び出すときに渡す引数の数で絞ります。',
  'api-clear':'絞り込み条件を解除します。','api-page':'次に表示する検索結果の範囲を選びます。',
  'references-kind':'宣言・呼び出しなど、名前の使われ方で絞ります。',
  'references-prev':'前の参照結果を表示します。','references-next':'次の参照結果を表示します。'
}

export function setupContextHelp() {
  const tip = document.createElement('div')
  tip.id = 'context-help'
  tip.setAttribute('role','tooltip')
  let timer = 0
  function hide() {
    clearTimeout(timer)
    tip.remove()
  }
  function register(control:HTMLElement, text:string) {
    const label = control.closest('label')
    const area = label?.querySelectorAll('input,select,button,textarea').length===1 ? label : control
    const shortcut = control.title
    if (shortcut) control.removeAttribute('title')
    if (area !== control) area.removeAttribute('title')
    const description = text + (shortcut ? '　'+shortcut : '')
    control.setAttribute('aria-description',description)
    function show() {
      hide()
      timer = window.setTimeout(()=>{
        if (!area.getClientRects().length) return
        const dialog = control.closest('dialog')
        if (!dialog && document.querySelector('dialog[open]')) return
        tip.textContent = description
        ;(dialog ?? document.body).append(tip)
        const rect = area.getBoundingClientRect()
        const x = Math.max(8,Math.min(rect.left,innerWidth-tip.offsetWidth-8))
        const below = rect.bottom+8
        const y = below+tip.offsetHeight+8<=innerHeight ? below : rect.top-tip.offsetHeight-8
        tip.style.left = x+'px'
        tip.style.top = Math.max(8,y)+'px'
      },300)
    }
    area.addEventListener('mouseenter',show)
    area.addEventListener('mouseleave',hide)
    control.addEventListener('focus',()=>{ if (control.matches(':focus-visible')) show() })
    control.addEventListener('blur',hide)
  }
  for (const [id,text] of Object.entries(help)) register(document.getElementById(id)!,text)
  const pages:Record<string,string> = {
    general:'文字サイズや折り返し、下書きの保存を設定します。',
    colors:'構文ごとの文字色や画面の配色を変えます。',
    keys:'操作ごとのショートカットを確認・変更します。',
    transfer:'設定をファイルに保存したり、以前の設定を読み込んだりします。'
  }
  document.querySelectorAll<HTMLElement>('.pref-tabs [data-page]').forEach(button=>register(button,pages[button.dataset.page!]))
  document.querySelectorAll<HTMLElement>('#color-panel input[type=range]').forEach(slider=>register(slider,'つまみを動かして成分の強さを 0～255 で調整します。'))
  register(document.querySelector<HTMLElement>('#color-panel select')!,'色の成分を原稿に書き込む順番を選びます。')
  for (const event of ['scroll','pointerdown','keydown','close']) document.addEventListener(event,hide,true)
  window.addEventListener('resize',hide)
  window.addEventListener('blur',hide)
}
