from typing import Literal

from pydantic import BaseModel, Field


class AvanceItem(BaseModel):
    fecha: str
    pct: int
    nota: str | None = None
    evidencia_url: str | None = None


class CompromisoOut(BaseModel):
    id: str
    descripcion: str
    responsable_email: str | None
    responsable_nombre: str | None
    fecha_compromiso: str | None
    status: str
    nudge: str
    token: str
    avances: list[AvanceItem]


class CompromisoPublicOut(BaseModel):
    descripcion: str
    fecha_compromiso: str | None
    status: str
    avances: list[AvanceItem]


class AvanceIn(BaseModel):
    pct: int = Field(ge=0, le=100)
    nota: str | None = None
    evidencia_url: str | None = None


class ResponsablePatch(BaseModel):
    responsable_email: str | None = None
    responsable_nombre: str | None = None
    fecha_compromiso: str | None = None
    prioridad: Literal["alta", "media", "baja"] | None = None


class DecisionIn(BaseModel):
    """El dueño decide sobre un acuerdo sugerido por el Consejo. Al aceptarlo puede ajustarlo antes.
    «pendiente» regresa un acuerdo descartado a las sugerencias."""
    decision: Literal["aceptado", "descartado", "pendiente"]
    descripcion: str | None = Field(default=None, max_length=2000)
    responsable_nombre: str | None = None
    responsable_email: str | None = None
    fecha_compromiso: str | None = None
    prioridad: Literal["alta", "media", "baja"] | None = None
