import { useCallback, useRef, useState } from "react";
import type { z } from "zod";

export type FormErrors<TValues extends Record<string, string | undefined>> = Partial<Record<keyof TValues, string>>;

function collectZodErrors<TValues extends Record<string, string | undefined>>(error: z.ZodError): FormErrors<TValues> {
  const next: FormErrors<TValues> = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !(key in next)) {
      next[key as keyof TValues] = issue.message;
    }
  }
  return next;
}

export function useZodForm<TValues extends Record<string, string | undefined>>({
  schema,
  defaultValues,
}: {
  schema: Readonly<{ safeParse(input: unknown): z.ZodSafeParseResult<TValues> }>;
  defaultValues: TValues;
}) {
  const [values, setValues] = useState<TValues>(() => ({ ...defaultValues }));
  const [errors, setErrors] = useState<FormErrors<TValues>>({});
  const valuesRef = useRef<TValues>(values);
  const schemaRef = useRef(schema);
  const submittedRef = useRef(false);

  schemaRef.current = schema;

  const setFieldValue = useCallback(<K extends keyof TValues>(name: K, value: string) => {
    const next = { ...valuesRef.current, [name]: value } as TValues;
    valuesRef.current = next;
    setValues(next);
    if (submittedRef.current) {
      const parsed = schemaRef.current.safeParse(next);
      setErrors(parsed.success ? {} : collectZodErrors<TValues>(parsed.error));
    }
  }, []);

  const getValues = useCallback(<K extends keyof TValues>(name: K): TValues[K] => valuesRef.current[name], []);

  const handleSubmit = useCallback(
    (onValid: (data: TValues) => void | Promise<void>, onInvalid?: (fieldErrors: FormErrors<TValues>) => void) =>
      () => {
        submittedRef.current = true;
        const parsed = schemaRef.current.safeParse(valuesRef.current);
        if (!parsed.success) {
          const nextErrors = collectZodErrors<TValues>(parsed.error);
          setErrors(nextErrors);
          onInvalid?.(nextErrors);
          return;
        }
        setErrors({});
        void onValid(parsed.data);
      },
    [],
  );

  const field = <K extends keyof TValues & string>(name: K) => ({
    name,
    value: typeof values[name] === "string" ? values[name] : "",
    onChangeText: (text: string) => setFieldValue(name, text),
    error: errors[name],
  });

  return { values, errors, getValues, field, handleSubmit };
}
