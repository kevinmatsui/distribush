"use client";

import { useActionState } from "react";
import { createProductAction, deleteProductAction, updateProductAction } from "@/app/(app)/settings/actions";
import { idleState } from "@/lib/workspaces/form-state";
import { NAME_MAX, URL_MAX, WEDGE_MAX } from "@/lib/workspaces/schemas";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "./form-bits";

type Product = { id: string; name: string; wedge: string; url: string | null };

function ProductFields({ prefix, product, state }: { prefix: string; product?: Product; state: Parameters<typeof valueOf>[0] }) {
  const err = state.fieldErrors ?? {};
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field id={`${prefix}-name`} label="Product name" errors={err.name}>
        {(a) => (
          <input {...a} name="name" required maxLength={NAME_MAX} defaultValue={valueOf(state, "name", product?.name ?? "")} className={inputClass} />
        )}
      </Field>
      <Field id={`${prefix}-url`} label="URL (optional)" errors={err.url}>
        {(a) => (
          <input
            {...a}
            name="url"
            type="url"
            inputMode="url"
            maxLength={URL_MAX}
            placeholder="https://"
            defaultValue={valueOf(state, "url", product?.url ?? "")}
            className={inputClass}
          />
        )}
      </Field>
      <Field id={`${prefix}-wedge`} label="Wedge" hint="The one-line reason people switch to it." errors={err.wedge} className="sm:col-span-2">
        {(a) => (
          <input {...a} name="wedge" maxLength={WEDGE_MAX} defaultValue={valueOf(state, "wedge", product?.wedge ?? "")} className={inputClass} />
        )}
      </Field>
    </div>
  );
}

export function ProductRow({ workspaceId, product, canEdit }: { workspaceId: string; product: Product; canEdit: boolean }) {
  const [state, action] = useActionState(updateProductAction, idleState);
  const [delState, delAction] = useActionState(deleteProductAction, idleState);

  if (!canEdit) {
    return (
      <div className="grid gap-1">
        <p className="font-medium">{product.name}</p>
        {product.wedge ? <p className="text-sm text-muted-foreground">{product.wedge}</p> : null}
        {product.url ? <p className="break-all text-sm">{product.url}</p> : null}
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      <form action={action} aria-label={`Product: ${product.name}`} className="grid gap-3" noValidate>
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="id" value={product.id} />
        <ProductFields key={state.submission} prefix={`product-${product.id}`} product={product} state={state} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton variant="outline" size="sm">
            Save product
          </SubmitButton>
          <FormMessage state={state} />
        </div>
      </form>
      <form action={delAction} className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="id" value={product.id} />
        <SubmitButton variant="ghost" size="sm" aria-label={`Delete product ${product.name}`}>
          Delete
        </SubmitButton>
        <FormMessage state={delState} />
      </form>
    </div>
  );
}

export function NewProductForm({ workspaceId }: { workspaceId: string }) {
  const [state, action] = useActionState(createProductAction, idleState);
  return (
    <form action={action} aria-label="Add a product" className="grid gap-3" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <ProductFields key={state.submission} prefix="new-product" state={state} />
      <div className="flex items-center gap-3">
        <SubmitButton>Add product</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
