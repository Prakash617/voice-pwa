"use client";

import { useState } from "react";
import {
  Check,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ProjectSidebarProps {
  projects: Project[];
  activeProjectId: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onRenameProject: (projectId: string, name: string) => void;
  onDeleteProject: (projectId: string) => void;
  onOpenSettings: () => void;
}

function formatProjectTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function getUserInitials(email?: string): string {
  if (!email) return "U";
  const local = email.split("@")[0] || "U";
  return local.slice(0, 2).toUpperCase();
}

export function ProjectSidebar({
  projects,
  activeProjectId,
  mobileOpen,
  onCloseMobile,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  onOpenSettings,
}: ProjectSidebarProps) {
  const { user, logout } = useAuth();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  const startEditing = (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    setEditingId(project.id);
    setDraftName(project.name);
  };

  const commitEdit = (projectId: string) => {
    if (draftName.trim()) {
      onRenameProject(projectId, draftName.trim());
    }
    setEditingId(null);
    setDraftName("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftName("");
  };

  const sidebarContent = (
    <aside className="flex h-full w-72 flex-col border-r border-border bg-[#0f1522] text-slate-200">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
        <div className="flex items-center gap-2">
          <div className="flex size-7 items-center justify-center rounded-lg bg-sky-400/15 text-sky-400">
            <MessageSquare className="size-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-100">
            Projects
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              onCreateProject();
              onCloseMobile();
            }}
            className="h-8 gap-1.5 rounded-lg border-sky-400/40 bg-sky-400/10 px-2.5 text-xs font-medium text-sky-300 hover:bg-sky-400/20 hover:text-sky-200"
          >
            <Plus className="size-3.5" />
            <span>New project</span>
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="md:hidden text-slate-400 hover:text-slate-100"
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <ScrollArea className="flex-1 px-2 py-2">
        <div className="flex flex-col gap-1">
          {projects.map((project) => {
            const isActive = project.id === activeProjectId;
            const isEditing = editingId === project.id;
            const ts = formatProjectTime(
              project.lastMessageAt || project.updatedAt || project.createdAt
            );

            return (
              <div
                key={project.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!isEditing) {
                    onSelectProject(project.id);
                    onCloseMobile();
                  }
                }}
                onKeyDown={(e) => {
                  if (!isEditing && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onSelectProject(project.id);
                    onCloseMobile();
                  }
                }}
                className={cn(
                  "group relative flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sky-400/50",
                  isActive
                    ? "border-sky-400/40 bg-[#172236] text-slate-100"
                    : "border-transparent bg-transparent text-slate-300 hover:bg-[#141c2d] hover:text-slate-100"
                )}
              >
                {isEditing ? (
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Input
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitEdit(project.id);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          cancelEdit();
                        }
                      }}
                      autoFocus
                      className="h-7 bg-[#0b0f17] px-2 text-xs text-slate-100"
                      aria-label="Project name"
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => commitEdit(project.id)}
                      aria-label="Save name"
                      className="text-emerald-400 hover:bg-emerald-500/15 hover:text-emerald-300"
                    >
                      <Check className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      onClick={cancelEdit}
                      aria-label="Cancel rename"
                      className="text-slate-400 hover:text-slate-200"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">
                        {project.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400 group-hover:hidden">
                        {ts}
                      </span>
                      <div
                        className="hidden shrink-0 items-center gap-0.5 group-hover:flex"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={(e) => startEditing(e, project)}
                          aria-label={`Rename ${project.name}`}
                          title="Rename project"
                          className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-slate-100"
                        >
                          <Pencil className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteProject(project.id);
                          }}
                          aria-label={`Delete ${project.name}`}
                          title="Delete project"
                          className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-400"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-xs text-slate-400">
                        {project.lastMessagePreview || "New conversation"}
                      </p>
                      <span className="hidden shrink-0 text-[10px] text-slate-500 group-hover:inline md:hidden">
                        {ts}
                      </span>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>

      <Separator className="bg-border" />

      <div className="flex items-center justify-between gap-2 px-3 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full border border-sky-400/40 bg-sky-400/15 text-xs font-semibold text-sky-300">
            {getUserInitials(user?.email)}
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-slate-200">
              {user?.email || "Signed in"}
            </p>
            <p className="text-[10px] text-slate-400">Active session</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                onClick={() => {
                  onOpenSettings();
                  onCloseMobile();
                }}
                aria-label="Settings"
                className="text-slate-400 hover:text-slate-100"
              >
                <Settings className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Settings</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                onClick={logout}
                aria-label="Logout"
                className="text-slate-400 hover:bg-red-500/10 hover:text-red-400"
              >
                <LogOut className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Sign out</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden h-full md:flex">{sidebarContent}</div>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
