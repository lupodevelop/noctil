# Converts the Amazon Lumberyard Bistro exterior (FBX, CC-BY 4.0, from
# https://developer.nvidia.com/orca/amazon-lumberyard-bistro) to GLB.
#
#   blender -b -P convert-bistro.py -- Bistro_v5_2/BistroExterior.fbx bistro.glb
#
# The FBX materials do not carry the PBR maps, so each material is rebuilt
# from the textures named after it: <name>_BaseColor (alpha = opacity),
# <name>_Specular (R occlusion, G roughness, B metalness: the glTF ORM
# layout), <name>_Normal (DirectX: green is flipped at load time, not here)
# and <name>_Emissive.
import os
import sys

import bpy

source, target = sys.argv[sys.argv.index("--") + 1 :]
textures = os.path.join(os.path.dirname(os.path.abspath(source)), "Textures")

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=source)


def image(name, suffix, colour):
    path = os.path.join(textures, f"{name}_{suffix}.dds")
    if not os.path.exists(path):
        return None
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    return img


missing = []
for material in bpy.data.materials:
    name = material.name.split(".")[0]
    base = image(name, "BaseColor", True)
    if base is None:
        missing.append(name)
        continue
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def tex(img):
        node = nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    b = tex(base)
    links.new(b.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(b.outputs["Alpha"], bsdf.inputs["Alpha"])

    spec = image(name, "Specular", False)
    if spec:
        s = tex(spec)
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(s.outputs["Color"], sep.inputs["Color"])
        links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    normal = image(name, "Normal", False)
    if normal:
        n = tex(normal)
        nm = nodes.new("ShaderNodeNormalMap")
        links.new(n.outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    emissive = image(name, "Emissive", True)
    if emissive:
        e = tex(emissive)
        links.new(e.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0

# Textures above 1024 px are scaled down: enough for a web demo, and the
# download stays small.
for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > 1024:
        f = 1024 / max(w, h)
        img.scale(max(1, int(w * f)), max(1, int(h * f)))

counts = {}
for obj in bpy.data.objects:
    counts[obj.type] = counts.get(obj.type, 0) + 1
print("objects:", counts)
print("materials:", len(bpy.data.materials), "without textures:", sorted(set(missing)))

bpy.ops.export_scene.gltf(
    filepath=target,
    export_format="GLB",
    export_image_format="WEBP",
    export_lights=True,
    export_apply=True,
    export_yup=True,
    export_gpu_instances=True,
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=7,
)
