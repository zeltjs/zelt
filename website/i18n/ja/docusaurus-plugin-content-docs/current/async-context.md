---
---

# 実行コンテキスト

Zeltは`AsyncLocalStorage`（ALS）なしでも実行できます。リクエストアクセサとmiddleware値は、どちらの方式でも同じAPIを使います。

| HTTP入口での操作 | `sync` | `async` |
|---|---|---|
| デフォルト引数で`request()`・`response()`・`middlewareValue(M)`を取得 | 可能 | 可能 |
| 取得済みのアクセサや値を`await`後に利用 | 可能 | 可能 |
| middlewareが`await`後に`next(value)`を呼ぶ | 可能 | 可能 |
| `await`後にコンテキスト取得関数を直接呼ぶ | エラー | 可能 |

`sync`では、フレームワークがメソッドを呼んだときの同期実行区間だけ、暗黙のコンテキスト取得ができます。タイマーや`.then()`のコールバックも区間外です。上流middlewareが`await`してから`next`を呼んでも、下流middlewareやhandlerの呼び出し時には新しく注入区間を開きます。

## 方式の選択

コンテキスト方式はアプリが宣言します。`createApp`の既定値は`async`です。`await`後に暗黙のコンテキスト取得を使わないアプリは`sync`を宣言します。

```typescript
import { createApp, http } from '@zeltjs/core';

const app = createApp([http({ controllers: [] })], { contextMode: 'sync' });
app.contextMode; // 'sync'
```

アダプタやruntimeが宣言された方式を変えることはありません。ALSが有効なNode上でも、`sync`のアプリは`sync`のままで、暗黙取得は非同期区間へ延長されません。

`async`のアプリを実行するにはALSが必要です。ALSは別エントリで提供される独立した機能で、core自体はNode組み込みモジュールをimportしません。runtimeを作成する前に有効にします。

```typescript
import { createApp, http } from '@zeltjs/core';
import { enableAsyncContext } from '@zeltjs/core/async-context';

enableAsyncContext();

const app = createApp([http({ controllers: [] })]);
const runtime = await app.createRuntime();
```

`enableAsyncContext()`は、同じ`@zeltjs/core`のインストールから作るすべてのアプリに効き、複数回呼んでも同じ状態です。`async`のアプリを実行可能にするだけで、アプリの方式は変えません。

Node・Bun・Lambda・Electronアダプタは`enableAsyncContext()`を呼びます。Cloudflare Workersでは`nodejs_compat`（または`nodejs_als`）を有効にし、Workerのentryでruntime作成前に`enableAsyncContext()`を呼びます。アダプタ自体はALSをimportしないため、`{ contextMode: 'sync' }`を宣言したアプリはこれらのフラグなしで動きます。txiki.js・tinyjsはALSを提供しないため、これらのランタイムで動かすアプリは`{ contextMode: 'sync' }`を宣言します。

ALSを有効にせず`async`のアプリのruntimeを作成すると、`TypeError`になります。自動で同期方式に切り替えはしません。

## 移植できるhandlerの書き方

フレームワークの入力は、呼び出し時に受け取ります。

```typescript
import { Controller, Get, request, response } from '@zeltjs/core';

@Controller('/users')
class UsersController {
  @Get('/:id')
  async find(req = request(), res = response()) {
    await Promise.resolve();
    return res.json({ id: req.pathParam('id') });
  }
}
```

`value = middlewareValue(MyMiddleware)`・`opts = middlewareOptions(MyMiddleware)`も同様です。reqはbodyキャッシュ・pathパラメータ・Hono Contextを保持します。middlewareは共有シングルトンのまま、引数と`next`が要求ごとの状態を保持します。保存した`next`を、そのmiddlewareの`use()`完了後に呼ぶことはできません。

後からコンテキストを読み書きする必要がある場合は、同期区間で実行ハンドルを捕捉します。

```typescript
import { captureContext, Controller, Get, request } from '@zeltjs/core';

@Controller('/example')
class ExampleController {
  @Get('/')
  async handle(req = request()) {
    const context = captureContext();
    await Promise.resolve();
    return context.run(() => ({ path: request().path(), method: req.method() }));
  }
}
```

`sync`で`context.run(async () => ...)`を使っても、暗黙取得ができるのはそのコールバックの最初の中断までです。必要な入力は`await`前に捕捉します。`setUser`・Sessionの更新関数・プラットフォームbindingの取得も同じ契約です。

## その他の機能

- ログ：`logger.child(bindings)`のbindingsは、両方式で`await`後も保持します。`withLogContext`の暗黙伝播が`await`を越えるのは`async`のみです。
- Task：`run()`・`runAndWait()`は両方式で使えます。`sync`では、実行中Taskがあると`shutdown()`が`TaskRunnerSynchronousShutdownError`になります。外部からの終了と、Task自身の終了待ちを区別できないためです。`runAndWait()`の完了後に終了するか、終了時のTask待機には`async`を使います。
- `afterResponse()`のTaskは、完了したリクエストのflush側スコープで実行します。登録時の一時的なstorageスコープ（DBトランザクションやログbindingsなど）は引き継ぎません。Taskに必要なデータやchild loggerは、handlerから戻る前に受け取っておきます。
- DB：自動トランザクション伝播には`async`が必要です。この変更でDBのトランザクション設計は変更していません。
- CLI・GraphQL：`args(...)`をメソッドのデフォルト引数で受け取ります。非同期のresolver解決後にも、呼び出し時の実行コンテキストを復元します。

`@zeltjs/testing`の`onTest`・`createTestTarget`は、`async`のアプリに対してALSを自動で有効にします。そのため、テストも本番と同じ方式で動きます。移植性を確認するテストでは、`{ contextMode: 'sync' }`を宣言したアプリを使います。
