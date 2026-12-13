import { useCallback, useMemo, useRef, useState } from "react";
import { useForm } from "@tanstack/react-form";
import { PencilIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface EditPostOwnerResult {
  postOwner: string;
  updateAll: boolean;
}

interface EditPostOwnerParams {
  post: string;
  title?: string;
  initialPostOwner: string;
  defaultUpdateAll?: boolean;
  cancelText?: string;
  confirmText?: string;
}

interface EditPostOwnerRequest extends EditPostOwnerParams {
  onConfirm: (result: EditPostOwnerResult) => void;
  onCancel: () => void;
}

function EditPostOwnerDialogContent({
  request,
}: {
  request: EditPostOwnerRequest;
}) {
  const defaultValues = useMemo<EditPostOwnerResult>(
    () => ({
      postOwner: request.initialPostOwner,
      updateAll: request.defaultUpdateAll ?? false,
    }),
    [request.initialPostOwner, request.defaultUpdateAll],
  );

  const form = useForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      request.onConfirm({
        postOwner: value.postOwner.trim(),
        updateAll: value.updateAll,
      });
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        form.handleSubmit();
      }}
    >
      <AlertDialogHeader>
        <AlertDialogMedia className="bg-primary/10 text-primary">
          <PencilIcon />
        </AlertDialogMedia>
        <AlertDialogTitle>
          {request.title ?? "Edit Post Owner"}
        </AlertDialogTitle>
        <form.Subscribe selector={(state) => state.values.updateAll}>
          {(updateAll) => (
            <AlertDialogDescription>
              {updateAll ? (
                <>
                  This will update the owner across <strong>all records</strong>{" "}
                  currently assigned to <b><code>{request.initialPostOwner}</code></b>.
                </>
              ) : (
                <>
                  This will only update the owner for post{" "}
                  <b><code>{request.post}</code></b>.
                </>
              )}
            </AlertDialogDescription>
          )}
        </form.Subscribe>
      </AlertDialogHeader>

      <div className="my-4 space-y-4">
        <form.Field
          name="postOwner"
          validators={{
            onChange: ({ value }) =>
              !value.trim() ? "Post owner is required" : undefined,
          }}
        >
          {(field) => (
            <div className="space-y-2">
              <Label htmlFor={field.name}>Post owner</Label>
              <Input
                id={field.name}
                name={field.name}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder="Enter post owner..."
                autoFocus
              />
              {field.state.meta.isTouched &&
                field.state.meta.errors.length > 0 && (
                  <p className="text-xs text-destructive">
                    {field.state.meta.errors.join(", ")}
                  </p>
                )}
            </div>
          )}
        </form.Field>

        <form.Field name="updateAll">
          {(field) => (
            <div className="flex items-center space-x-2">
              <Checkbox
                id={field.name}
                checked={field.state.value}
                onCheckedChange={(checked) =>
                  field.handleChange(checked === true)
                }
              />
              <Label
                htmlFor={field.name}
                className="text-sm font-normal leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                Update all records for this owner
              </Label>
            </div>
          )}
        </form.Field>
      </div>

      <AlertDialogFooter>
        <Button type="button" variant="outline" onClick={request.onCancel}>
          {request.cancelText ?? "Cancel"}
        </Button>
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting] as const}
        >
          {([canSubmit, isSubmitting]) => (
            <Button type="submit" disabled={!canSubmit || isSubmitting}>
              {request.confirmText ?? "Save"}
            </Button>
          )}
        </form.Subscribe>
      </AlertDialogFooter>
    </form>
  );
}

export function useEditPostOwnerDialog() {
  const [isOpen, setIsOpen] = useState(false);
  const requestRef = useRef<EditPostOwnerRequest | null>(null);

  const promptEdit = useCallback(
    (params: EditPostOwnerParams): Promise<EditPostOwnerResult | null> => {
      return new Promise((resolve) => {
        requestRef.current = {
          ...params,
          onConfirm: (result) => {
            setIsOpen(false);
            resolve(result);
          },
          onCancel: () => {
            setIsOpen(false);
            resolve(null);
          },
        };
        setIsOpen(true);
      });
    },
    [],
  );

  const handler = requestRef.current;

  const DialogComponent = useCallback(
    () => (
      <AlertDialog
        open={isOpen}
        onOpenChange={(open) => !open && handler?.onCancel()}
      >
        <AlertDialogContent size="sm">
          {handler && <EditPostOwnerDialogContent request={handler} />}
        </AlertDialogContent>
      </AlertDialog>
    ),
    [isOpen, handler],
  );

  return {
    promptEdit,
    DialogComponent,
  };
}
