import type { HttpModuleRef } from '@zeltjs/core';
import { Injectable, ZeltPluginConfigurationError } from '@zeltjs/core';
import { describeControllerSourceError, resolveControllerSources } from './controller-sources.lib';
import { emitAppType } from './emit.lib';
import { ZeltHonoClientGenerationError } from './generator.errors';
import type { GenerateOptions, HttpAppLike, HttpMetadata } from './generator.types';
import { selectModuleControllers } from './module-selection.lib';
import type { PortableEmitError } from './portable-app-type-emitter.service';
import { PortableAppTypeEmitterService } from './portable-app-type-emitter.service';

@Injectable()
export class GeneratorService {
  private readonly portableEmitter = new PortableAppTypeEmitterService();

  /** @throws {ZeltPluginConfigurationError | ZeltRouteConfigurationError | ZeltDecoratorUsageError | ZeltHonoClientGenerationError} */
  async generateFromApp(
    app: HttpAppLike,
    options: GenerateOptions,
    module?: HttpModuleRef,
  ): Promise<string> {
    const result = selectModuleControllers(app, module);
    if (!result.ok)
      throw new ZeltPluginConfigurationError({
        pluginName: 'hono-client',
        reason: 'invalid_app',
        details:
          result.error.kind === 'symbol_method'
            ? result.error.details
            : 'module has no controllers mounted in app.http',
      });
    return this.generateFromMetadata(result.value, options);
  }
  /** @throws {ZeltHonoClientGenerationError} */
  async generateFromMetadata(metadata: HttpMetadata, options: GenerateOptions): Promise<string> {
    const base = this.buildBaseContext(metadata, options);
    if (!options.portable) return this.emitStandard(base, options);
    return this.emitPortable(base, options);
  }

  private buildBaseContext(metadata: HttpMetadata, options: GenerateOptions) {
    return {
      metadata,
      distDir: options.distDir,
      ...(options.loadModule ? { loadModule: options.loadModule } : {}),
      ...(options.strict !== undefined ? { strict: options.strict } : {}),
      ...(options.onWarn ? { onWarn: options.onWarn } : {}),
    };
  }

  /** @throws {ZeltHonoClientGenerationError} */
  private async emitStandard(
    base: ReturnType<GeneratorService['buildBaseContext']>,
    options: Extract<GenerateOptions, { portable?: false }>,
  ): Promise<string> {
    const sources = await resolveControllerSources({
      ...base,
      ...(options.tsconfig && { tsconfig: options.tsconfig }),
    });
    if (!sources.ok) {
      throw new ZeltHonoClientGenerationError({
        reason:
          sources.error.kind === 'unknown_response' ? 'unknown_response' : 'source_emit_failed',
        details: describeControllerSourceError(sources.error),
      });
    }
    return emitAppType({ distDir: options.distDir, ...sources.value });
  }

  /** @throws {ZeltHonoClientGenerationError} */
  private async emitPortable(
    base: ReturnType<GeneratorService['buildBaseContext']>,
    options: Extract<GenerateOptions, { portable: true }>,
  ): Promise<string> {
    const result = await this.portableEmitter.emit({
      ...base,
      tsconfig: options.tsconfig,
      projectRoot: options.projectRoot,
      ...(options.allowExternalImports
        ? { allowExternalImports: options.allowExternalImports }
        : {}),
    });

    if (!result.ok) {
      const error = result.error;
      throw new ZeltHonoClientGenerationError(
        { reason: error.kind, details: this.portableErrorDetail(error) },
        this.portableErrorCause(error),
      );
    }

    return result.value;
  }

  private portableErrorDetail(error: PortableEmitError): string {
    if (error.kind === 'type_not_found') return error.typeName;
    if (error.kind === 'local_reference_leaked') return error.reference;
    if (error.kind === 'external_reference_leaked') return error.reference;
    return error.message;
  }

  private portableErrorCause(error: PortableEmitError): unknown {
    if (error.kind === 'source_emit_failed') return error.cause;
    if (error.kind === 'tsconfig_error') return error.cause;
    return undefined;
  }
}
