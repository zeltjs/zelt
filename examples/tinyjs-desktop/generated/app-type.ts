// THIS FILE IS GENERATED. DO NOT EDIT.

export type AppType = import('hono').Hono<import('hono/types').BlankEnv, {
    "/api/status": {
        $get: {
            input: Record<never, never>;
        } & {
            output: {
                runtime: string;
                desktop: string;
                transport: string;
                context: string;
            };
            outputFormat: "json";
            status: 200;
        };
    };
} & {
    "/api/tasks": {
        $get: {
            input: Record<never, never>;
        } & {
            output: {
                tasks: readonly {
                    readonly id: number;
                    readonly title: string;
                    readonly done: boolean;
                }[];
            };
            outputFormat: "json";
            status: 200;
        };
    };
} & {
    "/api/tasks": {
        $post: ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                readonly id: number;
                readonly title: string;
                readonly done: boolean;
            };
            outputFormat: "json";
            status: 201;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly {
                    readonly kind: string;
                    readonly type: string;
                    readonly message: string;
                    readonly path?: undefined | readonly import('hono/utils/types').JSONValue[];
                }[];
            };
            outputFormat: "json";
            status: 400;
        });
    };
} & {
    "/api/tasks/:id": {
        $patch: ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly {
                    readonly kind: string;
                    readonly type: string;
                    readonly message: string;
                    readonly path?: undefined | readonly import('hono/utils/types').JSONValue[];
                }[];
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                readonly id: number;
                readonly title: string;
                readonly done: boolean;
            };
            outputFormat: "json";
            status: 200;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                message: string;
            };
            outputFormat: "json";
            status: 404;
        });
    };
} & {
    "/api/tasks/:id": {
        $delete: ({
            input: {
                param: {
                    id: string;
                };
            } & Record<never, never>;
        } & {
            output: undefined;
            outputFormat: "body";
            status: 204;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & Record<never, never>;
        } & {
            output: {
                message: string;
            };
            outputFormat: "json";
            status: 404;
        });
    };
} & {
    "/api/window/title": {
        $post: ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly {
                    readonly kind: string;
                    readonly type: string;
                    readonly message: string;
                    readonly path?: undefined | readonly import('hono/utils/types').JSONValue[];
                }[];
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                title: string;
            };
            outputFormat: "json";
            status: 200;
        });
    };
}, "/">;
