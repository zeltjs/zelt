---
---

# Middleware

Middlewareクラスはルートハンドラの前に実行され、リクエスト、レスポンス、またはcontextを変更できます。

## Class Middleware {#class-middleware}

最もシンプルなmiddlewareの形は、`use()`メソッドを持つクラスです。HTTP primitiveへアクセスするには`request()`と`response()`を使います:

```typescript
import { Middleware, request, type Next } from '@zeltjs/core';

@Middleware
export class LoggingMiddleware {
  async use(next: Next, req = request()) {
    const start = Date.now();
    const result = await next();
    const duration = Date.now() - start;
    console.log(`[${req.method()}] ${req.path()} ${duration}ms`);
    return result;
  }
}
```

## Middleware Levels {#middleware-levels}

Zeltは3つのレベルでmiddlewareをサポートしており、**global → controller → method**の順に実行されます。

### Global Middleware {#global-middleware}

共有するMiddlewareは共通の親の `http()` に登録します。各登録は、そのモジュールと子孫に所属するルートに一致したときに一度だけ実行されます。パスの接頭辞が同じ兄弟モジュールには適用されません。

**挙動の変更** — パスとHTTPメソッドに一致するルートがなければ、モジュールのMiddlewareは実行されません。たとえば `/mypage` 配下で認証に失敗すると403を返す場合も、未登録のURLには404を返します。組み込みのCORSは引き続きプリフライトに応答できます。

未登録のGETにも認証を要求するには、`@Get('/*')` で404を返す専用の子モジュールを用意します。このモジュールには子を持たせず、認証を設定した親の `children` の末尾に置きます。親のControllerは子より先に登録されるため、親にワイルドカードを置くと子の有効なルートにも404を返すことがあります。

同じ接頭辞を持つ公開用の兄弟モジュールは、認証を設定したモジュールより先に登録します。たとえば、`GET /mypage/profile` を公開するモジュールを、`/mypage/*` を含むモジュールより先に置きます。順序が逆だと、ワイルドカードが先に一致し、公開ページでも認証を求められることがあります。

子モジュールは `blueprint()` で直下の宣言を公開します。起動が必要な機能は `runtimeFeatures()` が返し、Runtime が同じ機能の `realize(resolver)` を一度だけ実行します。マウントごとの経路は `resolveRoutes(app.http)` で起動前に取得できます。

親の `getChildren()` は登録した子モジュールの参照を返します。宣言は `child.blueprint()` で読み取れます。別のモジュールに宣言を委譲していても、Hono Client の `module` には実際に登録した子を指定します。

```typescript
import { createApp, Controller, Get, Middleware, request, type Next, http } from '@zeltjs/core';

@Middleware
class LoggingMiddleware {
  async use(next: Next, req = request()) {
    const start = Date.now();
    const result = await next();
    console.log(`[${req.method()}] ${req.path()} ${Date.now() - start}ms`);
    return result;
  }
}
@Controller('/users') class UserController { @Get('/') findAll() { return []; } }
// ---cut---
export const app = createApp([http({
    controllers: [UserController],
    middlewares: [LoggingMiddleware],
  })]);
```

### Controller Middleware {#controller-middleware}

`@UseMiddleware`でcontroller内の全メソッドへ適用します:

```typescript
import { Controller, Get, Middleware, UseMiddleware, type Next } from '@zeltjs/core';

@Middleware
class AuthMiddleware { async use(next: Next) { return next(); } }
// ---cut---
@UseMiddleware(AuthMiddleware)
@Controller('/admin')
export class AdminController {
  @Get('/dashboard')
  dashboard() {
    return { stats: [] };
  }
}
```

### Method Middleware {#method-middleware}

特定のメソッドへ適用します:

```typescript
import { Controller, Delete, Get, Middleware, UseMiddleware, request, type Next } from '@zeltjs/core';

@Middleware
class AdminOnlyMiddleware { async use(next: Next) { return next(); } }
// ---cut---
@Controller('/posts')
export class PostController {
  @Get('/')
  findAll() {
    return { posts: [] };
  }

  @UseMiddleware(AdminOnlyMiddleware)
  @Delete('/:id')
  remove(req = request()) {
    const id = req.pathParam('id');
    return { deleted: id };
  }
}
```

## Skipping Middleware {#skipping-middleware}

`@SkipMiddleware`を使うと、特定のmiddlewareをメソッドから除外できます:

```typescript
import { Controller, Get, Middleware, SkipMiddleware, type Next } from '@zeltjs/core';

@Middleware
class AuthMiddleware { async use(next: Next) { return next(); } }
// ---cut---
@Controller('/api')
export class ApiController {
  @Get('/protected')
  protected() {
    return { secret: 'data' };
  }

  @SkipMiddleware(AuthMiddleware)
  @Get('/health')
  health() {
    return { status: 'ok' };
  }
}
```

`@SkipMiddleware`をcontrollerクラスに適用すると、そのcontroller内の全てのルートからmiddlewareを除外できます:

```typescript
import { Controller, Get, Middleware, SkipMiddleware, type Next } from '@zeltjs/core';

@Middleware
class AuthMiddleware { async use(next: Next) { return next(); } }
// ---cut---
@SkipMiddleware(AuthMiddleware)
@Controller('/public')
export class PublicController {
  @Get('/health')
  health() {
    return { status: 'ok' };
  }

  @Get('/version')
  version() {
    return { version: '1.0.0' };
  }
}
```

クラスレベルとメソッドレベルのskip宣言は組み合わされます。controllerが`AuthMiddleware`をskipし、メソッドが`LoggingMiddleware`をskipしている場合、そのメソッドは両方をskipします。

より具体的なmiddlewareのアタッチは、クラスレベルのskipよりも優先されます。controllerに`@SkipMiddleware(AuthMiddleware)`が付いていても、あるメソッドに`@UseMiddleware(AuthMiddleware)`が付いていれば、そのメソッドでは`AuthMiddleware`が実行されます。同じメソッドに`@UseMiddleware(AuthMiddleware)`と`@SkipMiddleware(AuthMiddleware)`の両方が付いている場合は、メソッドレベルのskipが優先されます。

`CorsMiddleware`と`SecureHeadersMiddleware`は、全てのHTTPアプリで自動的に登録されます。デフォルト設定、設定オプション、skipの例、CORSプリフライトの挙動については[HTTP Security](./http-security.md)を参照してください。

## Middleware Values {#middleware-values}

middlewareは、後続のコードに型付きの値を提供できます。値の提供には `Next<T>` 型と `next(value)` を、読み取りには `middlewareValue(M)` を使います。文字列キーやmodule augmentationを管理する必要はありません。

### Providing a Value {#providing-a-value}

値を提供するmiddlewareは、それを `Next<T>` に宣言し、`next(value)` に渡します。

```typescript
import { Middleware, request, type Next } from '@zeltjs/core';

declare function verifyToken(token: string): Promise<{ id: number; name: string } | null>;
// ---cut---
@Middleware
export class AuthMiddleware {
  async use(next: Next<{ id: number; name: string }>, req = request()) {
    const token = req.header('Authorization');
    const user = token ? await verifyToken(token) : null;
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    return next(user);
  }
}
```

`Next<T>` は引数を必須とするため、値を渡さずに `next()` を呼び出すと型エラーになります。何も提供しないmiddlewareは、これまでの例のようにそのまま `Next` 型を使い続けます。

### Reading a Value {#reading-a-value}

handler、そして他のmiddlewareも、提供された値をパラメータのデフォルト値として渡す `middlewareValue(M)` で読み取ります。

```typescript
import { Controller, Get, Middleware, UseMiddleware, request, middlewareValue, type Next } from '@zeltjs/core';

@Middleware
class AuthMiddleware {
  async use(next: Next<{ id: number; name: string }>, req = request()) {
    return next({ id: 1, name: 'placeholder' });
  }
}
// ---cut---
@UseMiddleware(AuthMiddleware)
@Controller('/profile')
export class ProfileController {
  @Get('/')
  getProfile(user = middlewareValue(AuthMiddleware)) {
    return { id: user.id, name: user.name };
  }
}
```

型は `M` 自身の `Next<T>` 宣言をそのまま反映します(例えば `Next<string | undefined>` を宣言するmiddlewareであれば、読み取れる値もnullableになります)。この例では `AuthMiddleware` が `next(user)` を呼ぶ前に401レスポンスで短絡するため、handlerが実行される時点で値の存在は保証されています。middlewareが他のmiddlewareの値を読み取る場合も、自身の`use()`メソッドのパラメータのデフォルト値として同じ方法で読み取ります。

### Reading Requires the Middleware {#reading-requires-the-middleware}

`middlewareValue(M)` の呼び出しは、次の2つの場合に即座にそのmiddleware名を含むエラーをスローします — ルートにそのmiddlewareが適用されていない場合、そして適用されていても`next(value)`が一度も呼ばれておらず値が記録されていない場合です。黙って`undefined`が返ることはありません。middlewareをルートに適用する方法自体は従来どおりで、controllerやmethodへの`@UseMiddleware`、またはmoduleの`middlewares`を使います。

## Dependency Injection {#dependency-injection}

依存性注入が必要なmiddlewareでは、`@Middleware`を使います:

```typescript
import { Config, Env, Middleware, inject, request } from '@zeltjs/core';
import type { Next } from '@zeltjs/core';

@Config
class AuthConfig {
  constructor(private env = inject(Env)) {}

  get secret() {
    return this.env.getString('AUTH_SECRET');
  }
}

@Middleware
export class AuthMiddleware {
  constructor(private config = inject(AuthConfig)) {}

  async use(next: Next, req = request()) {
    const secret = this.config.secret;
    // ... 認証ロジック
    return next();
  }
}
```

class middlewareは、function middlewareと同じ方法で使えます:

```typescript
import { Controller, UseMiddleware, Middleware, Get, type Next } from '@zeltjs/core';

@Middleware class AuthMiddleware { async use(next: Next) { return next(); } }
// ---cut---
@UseMiddleware(AuthMiddleware)
@Controller('/admin')
export class AdminController {
  @Get('/') index() { return { ok: true }; }
}
```

## Middleware with Options {#middleware-with-options}

設定が必要なmiddlewareは`MiddlewareWithOptions<TOptions>`を継承し、オプションを`middlewareOptions()`でパラメータデフォルト値として読み取ります — `request()`や`middlewareValue()`と同じパターンです:

```typescript
import { Middleware, MiddlewareWithOptions, middlewareOptions, type Next } from '@zeltjs/core';
// ---cut---
interface RateLimitOptions {
  limit: number;
  windowSec: number;
}

@Middleware
export class RateLimitMiddleware extends MiddlewareWithOptions<RateLimitOptions> {
  async use(next: Next, opts = middlewareOptions(RateLimitMiddleware)) {
    const { limit, windowSec } = opts;
    // ... レート制限ロジック
    return next();
  }
}
```

オプションは、middlewareを適用する場所で`.with()`を使って渡します:

```typescript
import { Controller, Middleware, MiddlewareWithOptions, Post, UseMiddleware, middlewareOptions, type Next } from '@zeltjs/core';

interface RateLimitOptions {
  limit: number;
  windowSec: number;
}

@Middleware
class RateLimitMiddleware extends MiddlewareWithOptions<RateLimitOptions> {
  async use(next: Next, opts = middlewareOptions(RateLimitMiddleware)) {
    return next();
  }
}
// ---cut---
@Controller('/api')
export class ApiController {
  @UseMiddleware(RateLimitMiddleware.with({ limit: 10, windowSec: 60 }))
  @Post('/submit')
  submit() {
    return { submitted: true };
  }
}
```

オプションを取るmiddlewareの登録は常に`.with()`を通して行います。素のクラスをそのまま登録すると型エラーになります — 実行に使うオプションが存在しないためです。

オプションを持たないmiddlewareは何も継承せず、これまでの例のとおり素のクラスをそのまま登録します。

### オプション付きmiddlewareの値を読む {#reading-values-from-middleware-with-options}

オプションを取るmiddlewareが提供する値を読むには、`.with()`の戻り値を`const`に入れ、middlewareを適用する場所と`middlewareValue()`の両方で同じ`const`を使います:

```typescript
import { Controller, Get, Middleware, MiddlewareWithOptions, UseMiddleware, middlewareOptions, middlewareValue, type Next } from '@zeltjs/core';

interface AuthOptions {
  role: 'admin' | 'member';
}

@Middleware
class UserAuthMiddleware extends MiddlewareWithOptions<AuthOptions> {
  async use(next: Next<{ id: number; role: string }>, opts = middlewareOptions(UserAuthMiddleware)) {
    return next({ id: 1, role: opts.role });
  }
}
// ---cut---
// user-auth.middleware.ts
export const adminAuth = UserAuthMiddleware.with({ role: 'admin' });

// admin.controller.ts
@UseMiddleware(adminAuth)
@Controller('/admin')
export class AdminController {
  @Get('/me')
  me(admin = middlewareValue(adminAuth)) {
    return { id: admin.id, role: admin.role };
  }
}
```

`.with()`は呼び出しごとに、それぞれ別のmiddlewareとして扱われます。ルートの登録に使った`.with()`と`middlewareValue()`に渡した`.with()`が別の呼び出しだと、たとえオプションが同一でも両者は一致しません — `middlewareValue()`からはルートに適用されていないmiddlewareに見え、例外になります。必ず1つの`const`を共有してください。

同じmiddlewareクラスを異なるオプションで複数回適用することもできます。それぞれの適用は独立して実行され、各`const`は自分の値を読み取ります。

## Request Flow {#request-flow}

```mermaid
flowchart LR
  REQ["Request"] --> G
  subgraph G["グローバルMiddleware"]
    subgraph C["Controller Middleware"]
      subgraph M["メソッドMiddleware"]
        RH["Route Handler"]
      end
    end
  end
  G --> RES["Response"]
```

Middlewareは`await next()`の前後どちらにロジックを置くかによって、ルートハンドラの前後両方を処理できます。

## Execution Order {#execution-order}

Middlewareは次の順序で実行されます:

1. **グローバルmiddleware**(配列の順序どおり)
2. **controller middleware**(デコレータの順序どおり)
3. **メソッドmiddleware**(デコレータの順序どおり)
4. **ルートハンドラ**
5. **ハンドラ後のmiddleware**(`next()`後は逆順)

```typescript
import { Middleware, type Next } from '@zeltjs/core';
// ---cut---
@Middleware
class GlobalMiddleware {
  async use(next: Next) {
    console.log('1. global before');
    const result = await next();
    console.log('6. global after');
    return result;
  }
}

@Middleware
class ControllerMiddleware {
  async use(next: Next) {
    console.log('2. controller before');
    const result = await next();
    console.log('5. controller after');
    return result;
  }
}

@Middleware
class MethodMiddleware {
  async use(next: Next) {
    console.log('3. method before');
    const result = await next();
    console.log('4. method after');
    return result;
  }
}
```

## Common Patterns {#common-patterns}

Middlewareはクラスとして記述します。フレームワークのprimitiveには`request()`、`withResponseHeaders()`、`middlewareValue()`を使います。

### Restrict Access {#restrict-access}

serviceを注入する必要がある場合はclass middlewareを使います:

```typescript
import { Middleware, Injectable, inject, currentUser, type Next } from '@zeltjs/core';

@Injectable() class AuthService { isAdmin(user: unknown) { return false; } }
// ---cut---
@Middleware
export class RequireAdmin {
  constructor(private authService = inject(AuthService)) {}

  async use(next: Next) {
    const user = currentUser();
    if (!this.authService.isAdmin(user)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }
    return next();
  }
}
```

### Add Response Headers {#add-response-headers}

レスポンスヘッダーには`withResponseHeaders()`を使います:

```typescript
import { Middleware, withResponseHeaders, type Next } from '@zeltjs/core';
// ---cut---
@Middleware
class PoweredByMiddleware {
  async use(next: Next) {
    return withResponseHeaders(await next(), (headers) => {
      headers.set('X-Powered-By', 'zelt');
    });
  }
}
```

同じヘッダーで複数の値を保持したい場合は`headers.append()`を使います:

```typescript
import { Middleware, withResponseHeaders, type Next } from '@zeltjs/core';
// ---cut---
@Middleware
class CacheTagMiddleware {
  async use(next: Next) {
    return withResponseHeaders(await next(), (headers) => {
      headers.set('Cache-Tag', 'api');
      headers.append('Cache-Tag', 'users');
    });
  }
}
```

### Measure Response Time {#measure-response-time}

```typescript
import { Middleware, withResponseHeaders, type Next } from '@zeltjs/core';
// ---cut---
@Middleware
class TimingMiddleware {
  async use(next: Next) {
    const start = Date.now();
    return withResponseHeaders(await next(), (headers) => {
      headers.set('X-Response-Time', `${Date.now() - start}ms`);
    });
  }
}
```

## 応答の差し替えとヘッダー {#response-and-hono}

`await next()` は下流の実行結果 `HttpExecutionResult` を返します。`result.response` がクライアントに送る Web 標準の応答です。コントローラーと各ミドルウェアの例外は、直前のミドルウェアに戻る前にエラー境界で応答に変換されます。通常の戻り値は `kind: 'returned'`、例外から生成された結果は `kind: 'thrown'` で、後者では `result.error` から元の例外を取得できます。

`return result` と `withResponseHeaders(result, ...)` は実行結果の種類と原因を保ちます。新しい応答を返すと、以前のヘッダーと原因は引き継がれません。原因だけを残す場合は `.cause(result)` を指定します。原因に含まれる元の本文は、差し替え時に破棄されることがあります。

```typescript
import { Middleware, response, type Next } from '@zeltjs/core';

@Middleware
class Recover {
  async use(next: Next) {
    const result = await next();
    if (result.kind === 'thrown' && result.response.status === 503) {
      return response().cause(result).json({ available: false });
    }
    return result;
  }
}
```

Hono のミドルウェアを使うのは組み込みの CORS と SecureHeaders に限ります。`fromHonoMiddleware()` と `@zeltjs/core/hono` は廃止しました。アプリ側で応答を加工するには Zelt のミドルウェアを使います。差し替え後も必要なヘッダーは、外側のミドルウェアで最終応答に付けます。

```typescript
import { Middleware, type Next, withResponseHeaders } from '@zeltjs/core';

@Middleware
class Trace {
  async use(next: Next) {
    return withResponseHeaders(await next(), headers => {
      headers.set('X-Trace', 'complete');
    });
  }
}
```
