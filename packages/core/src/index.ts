export type {
  App,
  App as FeatureApp,
  CreateAppOptions,
  CreateRuntimeOptions,
  FeatureName,
  ReadyResult,
  ReservedAppKey,
  ReservedAppProperties,
  RuntimeApp,
  RuntimeFeature,
  RuntimeShutdownOptions,
  ValidFeatures,
} from './app';
export {
  createApp,
  FeatureInjectionError,
  injectFeature,
  RESERVED_APP_KEYS,
  RuntimeShutdownService,
} from './app';
export type {
  HttpFetchTarget,
  HttpListenOptions,
  HttpServerHandle,
  HttpServerShutdownRegistration,
} from './built-in-service';
export { HttpListenerService, HttpRequestConfig, HttpServerAdaptor } from './built-in-service';
export type { Signal, SignalHandler } from './built-in-service/cli';
export { CliConfig } from './built-in-service/cli';
export type { ConfigClass } from './built-in-service/config';
export { Config, overrideConfig } from './built-in-service/config';
export { Env, EnvAdaptor } from './built-in-service/env';
export type {
  LogContext,
  LogEntry,
  LoggerFormatter,
  LoggerTransport,
  LogLevel,
  TransportBinding,
} from './built-in-service/logger';
export {
  ConsoleTransport,
  getLogContext,
  JsonlFormatter,
  Logger,
  LoggerConfig,
  LoggerService,
  PrettyFormatter,
  PrettyFormatterConfig,
  withLogContext,
} from './built-in-service/logger';
export { WaitUntilAdaptor } from './built-in-service/wait-until';
export type {
  CommandCapabilities,
  ConfiguredFeature,
  FeatureCaps,
  FeatureClass,
  FeatureManagedClass,
  FeatureReadyCapabilities,
  HttpCapabilities,
  HttpMountableCapabilities,
  HttpMountableFeatureModule,
  HttpStaticCapabilities,
  NamespacedCaps,
  RegisteredRuntimeShutdown,
  RegisterRuntimeShutdown,
  RuntimeShutdownCallback,
  SchedulerCapabilities,
  ServiceResolver,
  StaticNamespacedCaps,
  ZeltPrebuilt,
} from './features';
// Feature factories
export {
  CommandFeature,
  command,
  Feature,
  HTTP_FEATURE_KEY,
  HttpFeature,
  http,
  SchedulerFeature,
  scheduler,
} from './features';
export type {
  ArgDefinition,
  ArgsDefinition,
  CommandClass,
  CommandContext,
  CommandRunner,
  InferArgs,
  InferOptions,
  OptionDefinition,
  OptionsDefinition,
} from './features/command/command.types';
export type { CommandMetadata } from './features/command/definition';
export { Command, getCommandMetadata } from './features/command/definition';
export type { ExecResult } from './features/command/exec-result.types';
export type { CommandContextStore } from './features/command/input';
export {
  cliSchema,
  cliUnion,
  formatCommandHelp,
  runInCommandContext,
} from './features/command/input';
export type {
  ArgDef,
  CommandInputSchema,
  InferSchema,
  OptionDef,
  SchemaDefinition,
  SchemaUnion,
  VariadicDef,
} from './features/command/input/command-schema.types';
export { args } from './features/command/input/injection';
export { DefaultErrorHandler } from './features/http/error/default.error-handler';
export type {
  BadRequestErrorBody,
  ErrorBody,
  ForbiddenErrorBody,
  InternalErrorBody,
  RequestErrorReply,
  UnauthorizedErrorBody,
  UnsupportedMediaTypeErrorBody,
  ValidationErrorBody,
  ValidationIssue,
} from './features/http/error/error.types';
export { ErrorHandler } from './features/http/error/error-handler.decorator';
export { StrictErrorHandler } from './features/http/error/strict.error-handler';
export type {
  ControllerClass,
  HttpBlueprint,
  HttpChildOptions,
  HttpModuleOptions,
  HttpModuleRef,
  HttpMountableRouter,
  HttpOptions,
} from './features/http/http.types';
export type { MiddlewareOptionsClass, MiddlewareOptionsOf } from './features/http/middleware';
export { MiddlewareWithOptions } from './features/http/middleware';
// HTTP primitives
export type { AuthRoles, AuthUser } from './features/http/middleware/auth';
export { currentRoles, currentUser, setUser } from './features/http/middleware/auth';
export { AuthenticationMiddleware } from './features/http/middleware/auth/authentication.middleware';
// HTTP decorators
export { Authorized } from './features/http/middleware/auth/authorized.decorator';
export { RoleMiddleware } from './features/http/middleware/auth/role.middleware';
export { CorsConfig } from './features/http/middleware/cors/cors.config';
export { CorsMiddleware } from './features/http/middleware/cors/cors.middleware';
export { Middleware } from './features/http/middleware/middleware.decorator';
export type {
  BoundMiddleware,
  ErrorHandlerClass,
  ErrorHandlerInstance,
  ErrorHandlerResult,
  MiddlewareClass,
  MiddlewareIdentifier,
  MiddlewareInput,
  MiddlewareInstance,
  MiddlewareOutput,
  MiddlewareResult,
  Next,
  RequestContext,
} from './features/http/middleware/middleware.types';
export { SecureHeadersConfig } from './features/http/middleware/secure-headers/secure-headers.config';
export { SecureHeadersMiddleware } from './features/http/middleware/secure-headers/secure-headers.middleware';
export { SkipMiddleware } from './features/http/middleware/skip-middleware.decorator';
export { UseMiddleware } from './features/http/middleware/use-middleware.decorator';
export type { ValidationFailedContext } from './features/http/request';
export {
  AsyncValidationUnsupportedException,
  BadRequestException,
  requestContext,
  UnsupportedMediaTypeException,
  ValidationFailedException,
} from './features/http/request';
export type {
  MiddlewareValueOf,
  ParsedBody,
} from './features/http/request/injection';
export { middlewareOptions, middlewareValue, request } from './features/http/request/injection';
export type {
  ExtractRequestBody,
  ExtractRequestBodyInput,
  ExtractRequestBodyIssue,
  HasRequestBody,
  RequestAccessor,
  RequestBodyAccessor,
} from './features/http/request/validated.types';
export type {
  CookieOptions,
  HttpExecutionResult,
  HttpReply,
  HttpReplyFormat,
  HttpStatusCode,
  ResponseBuilder,
  TypedResponse,
  ZeltSSEMessage,
  ZeltSSEWriter,
  ZeltStreamWriter,
} from './features/http/response';
export { response, withResponseHeaders } from './features/http/response';
export { routeResponseSources } from './features/http/route-responses.feature';
export type { HttpMethod, ResolvedRoute, RouteScope } from './features/http/routing';
export { collectControllers, getControllerMetadata, resolveRoutes } from './features/http/routing';
export { Controller } from './features/http/routing/controller.decorator';
export { Delete, Get, Patch, Post, Put } from './features/http/routing/http-method.decorator';
export type { HttpServerCapabilities } from './features/http-server/http-server.feature';
export { HttpServerFeature, httpServer } from './features/http-server/http-server.feature';
// Scheduler decorators
export { Cron } from './features/scheduler/schedule/cron.decorator';
export { Daily } from './features/scheduler/schedule/daily.decorator';
export { Every } from './features/scheduler/schedule/every.decorator';
export { Hourly } from './features/scheduler/schedule/hourly.decorator';
export { Scheduled } from './features/scheduler/schedule/scheduled.decorator';
export { Weekly } from './features/scheduler/schedule/weekly.decorator';
export type { SchedulerClass } from './features/scheduler/scheduler.types';
export type { TaskFunction, TaskOptions } from './features/task';
export { TaskService } from './features/task';
export type { CapturedContext, ContextMode, ContextStorage, Lifecycle } from './kernel';
export { captureContext, createContextStorage, LifecycleManager, runInContext } from './kernel';
// DI primitives
// DI
export { Injectable, inject } from './kernel/di';
export type { CoreErrorContextMap, HttpExceptionClass } from './kernel/errors';
// Errors
export {
  defineHttpException,
  HTTPException,
  ZeltAppConfigurationError,
  ZeltCommandArgumentError,
  ZeltCommandExecutionError,
  ZeltContextNotAvailableError,
  ZeltDecoratorUsageError,
  ZeltEnvError,
  ZeltLifecycleStateError,
  ZeltMiddlewareExecutionError,
  ZeltMiddlewareOptionsUnavailableError,
  ZeltMiddlewareValueUnavailableError,
  ZeltNotImplementedError,
  ZeltPluginConfigurationError,
  ZeltRouteConfigurationError,
  ZeltSchemaValidationError,
} from './kernel/errors';
export type { ReadyValue } from './kernel/internal';
